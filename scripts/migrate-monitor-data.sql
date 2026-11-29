-- Run only through the local migration wrapper, after all schema migrations.
-- No permanent compatibility functions, views, or triggers are added.
lock table public.devices,public.metric_samples,public.device_latest,public.metric_rollups,public.bandwidth_buckets,public.bandwidth_daily in share row exclusive mode;
create temporary table migration_cutover on commit drop as select /* CUTOVER */ as cutoff;
-- Match the current shared configuration contract, including type validation.
create temporary table migration_defaults(key text primary key, fallback jsonb, lo numeric, hi numeric, integral boolean) on commit drop;
insert into migration_defaults values
 ('sample_interval','10',5,300,true),('upload_interval','60',15,900,true),
 ('wifi_interval','30',15,900,true),('process_interval','60',30,1800,true),
 ('detail_interval','300',60,3600,true),('buffer_kb','2048',1024,4096,true),
 ('logs_enabled','true',null,null,false),('log_severity','5',0,7,true),
 ('privacy_addresses','false',null,null,false),('diagnostics_enabled','false',null,null,false),
 ('retention_raw_days','3',1,7,true),('retention_logs_days','7',1,14,true),
 ('monthly_quota_gb','0',0,100000,false),('billing_day','1',1,31,true),
 ('billing_timezone','"router"',null,null,false);
with normalized as (
 select d.id,jsonb_object_agg(k.key,case
   when k.lo is not null then case when jsonb_typeof(d.config->k.key)='number'
     then to_jsonb(least(k.hi,greatest(k.lo,case when k.integral then trunc((d.config->>k.key)::numeric) else (d.config->>k.key)::numeric end)))
     else k.fallback end
   when k.key='billing_timezone' then case when jsonb_typeof(d.config->k.key)='string'
     and length(d.config->>k.key)<=80 and (d.config->>k.key)~'^[A-Za-z0-9_+/-]+$'
     and ((d.config->>k.key)='router' or exists(select 1 from pg_timezone_names z where lower(z.name)=lower(d.config->>k.key)))
     then d.config->k.key else k.fallback end
   when jsonb_typeof(d.config->k.key)='boolean' then d.config->k.key else k.fallback end) as config
 from public.devices d cross join migration_defaults k group by d.id
), changed as (
 update public.devices d set config=n.config from normalized n
 where d.id=n.id and d.config is distinct from n.config returning d.id
) select count(*) as normalized_device_configs from changed;

-- Convert old station lists only where the radio and stable client identity match.
-- Preserve the original fields in the source record for audit.
create function pg_temp.migrate_station_detail(source jsonb) returns jsonb
language sql stable set search_path=pg_catalog as $$
 select case when jsonb_typeof(source->'wifi'->'radios')='array'
  and jsonb_typeof(coalesce(source->'stations',source->'wifi_stations'))='array'
 then jsonb_set(source,'{wifi,radios}',coalesce((
  select jsonb_agg(case when radio ? 'clients' then radio else
   radio||jsonb_build_object('clients',coalesce((
    select jsonb_agg(client-'radio' order by client->>'client_id')
    from jsonb_array_elements(coalesce(source->'stations',source->'wifi_stations')) client
    where jsonb_typeof(client)='object' and client->>'radio'=radio->>'name'
      and client->>'client_id' ~ '^[A-Za-z0-9_-]{1,128}$'
      and (select count(*) from jsonb_array_elements(source->'wifi'->'radios') r where r->>'name'=radio->>'name')=1
   ),'[]'::jsonb)) end order by position)
  from jsonb_array_elements(source->'wifi'->'radios') with ordinality as radios(radio,position)
 ),'[]'::jsonb))
 else source end
$$;
with candidates as (
 select device_id,boot_id,seq,pg_temp.migrate_station_detail(detail) converted
 from public.metric_samples where detail ? 'stations' or detail ? 'wifi_stations'
), changed as (
 update public.metric_samples s set detail=c.converted from candidates c
 where (s.device_id,s.boot_id,s.seq)=(c.device_id,c.boot_id,c.seq)
 and s.detail is distinct from c.converted and octet_length(c.converted::text)<=16384
 returning s.device_id
) select count(*) as converted_historical_station_snapshots from changed;
with candidates as (
 select device_id,pg_temp.migrate_station_detail(detail) converted
 from public.device_latest where detail ? 'stations' or detail ? 'wifi_stations'
), changed as (
 update public.device_latest s set detail=c.converted from candidates c
 where s.device_id=c.device_id and s.detail is distinct from c.converted
 and octet_length(c.converted::text)<=16384 returning s.device_id
) select count(*) as converted_latest_station_snapshots from changed;
drop function pg_temp.migrate_station_detail(jsonb);

-- Repair only fully recoverable rollup validity counts. Null is unknown, not zero.
with retained as (
 select s.device_id,r,to_timestamp(floor(extract(epoch from s.effective_at)/r)*r) bucket,
   count(*) sample_count,count(s.rx_bytes_delta) rx_count,count(s.tx_bytes_delta) tx_count
 from public.metric_samples s cross join unnest(array[60,900,3600,86400]) as resolution(r)
 group by 1,2,3
), repaired as (
 update public.metric_rollups a set rx_delta_count=r.rx_count,tx_delta_count=r.tx_count
 from retained r where a.device_id=r.device_id and a.resolution_s=r.r and a.bucket=r.bucket
 and a.sample_count=r.sample_count and (a.rx_delta_count is null or a.tx_delta_count is null)
 returning a.device_id
) select count(*) as repaired_rollup_counts from repaired;

-- Backfill from retained, actual per-interface raw observations only.
-- A bucket already present in the new ledger is never modified.
-- A repeated run cannot count the same bucket again. Daily legacy totals
-- remain available in the original table but are not manufactured into intervals.
with inserted as (
 insert into public.bandwidth_buckets(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s,uncertain_intervals)
 with observations as (
  select s.device_id,s.effective_at as finish,i->>'role' as role,i->>'name' as interface_name,
   case when coalesce((i->>'reset')::bool,false) then null else (i->>'rx_delta')::numeric end rx,
   case when coalesce((i->>'reset')::bool,false) then null else (i->>'tx_delta')::numeric end tx,
   case when not coalesce((i->>'reset')::bool,false) then (i->>'elapsed_s')::float8 end elapsed
  from public.metric_samples s cross join lateral jsonb_array_elements(coalesce(s.interfaces,'[]')) i
  where s.effective_at < (select cutoff from migration_cutover)
   and s.effective_at >= now()-interval '400 days'
   and i->>'role' in ('wan','usbwan') and length(i->>'name') between 1 and 32
 ), intervals as (
  select *,case when elapsed>0 and elapsed<=900 then finish-make_interval(secs=>elapsed) else finish end as start_at
  from observations
 ), parts as (
  select o.*,b.bucket,
   case when elapsed>0 and elapsed<=900 then
     case when start_at>=b.bucket then 0 else least(1,extract(epoch from b.bucket-start_at)::numeric/elapsed::numeric) end else 0 end lo,
   case when elapsed>0 and elapsed<=900 then
     case when finish<=b.bucket+interval '15 minutes' then 1 else least(1,extract(epoch from b.bucket+interval '15 minutes'-start_at)::numeric/elapsed::numeric) end else 1 end hi,
   (elapsed is null or elapsed<=0 or elapsed>900 or rx is null or tx is null
    or date_bin('15 minutes',start_at,'2000-01-01 UTC'::timestamptz)
       <>date_bin('15 minutes',greatest(start_at,finish-interval '1 microsecond'),'2000-01-01 UTC'::timestamptz)) as uncertain
  from intervals o cross join lateral generate_series(
   date_bin('15 minutes',start_at,'2000-01-01 UTC'::timestamptz),
   date_bin('15 minutes',greatest(start_at,finish-interval '1 microsecond'),'2000-01-01 UTC'::timestamptz),
   interval '15 minutes') as b(bucket)
 )
 select device_id,bucket,role,interface_name,sum(floor(rx*hi)-floor(rx*lo)),sum(floor(tx*hi)-floor(tx*lo)),
  sum(case when elapsed>0 and elapsed<=900 and (rx is not null or tx is not null)
      then (hi-lo)::float8*elapsed end),greatest(1,count(*) filter(where uncertain))
 from parts where bucket+interval '15 minutes'<=(select cutoff from migration_cutover) group by 1,2,3,4 order by 1,2,3,4

 on conflict(device_id,bucket,role,interface_name) do nothing
 returning device_id
) select count(*) as recovered_billing_buckets from inserted;
select count(*) as preserved_legacy_daily_rows from public.bandwidth_daily;
