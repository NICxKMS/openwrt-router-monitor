-- Durable quarter-hour uplink accounting. No historical backfill from UTC daily
-- totals: their lost sub-day boundaries cannot be reconstructed reliably.
create table public.bandwidth_buckets (
 device_id uuid references public.devices(id) on delete cascade,
 bucket timestamptz not null,
 role text not null check(role in ('wan','usbwan')),
 interface_name text not null check(length(interface_name)<=32),
 rx_bytes numeric,tx_bytes numeric,coverage_s double precision,
 uncertain_intervals bigint not null default 0,
 primary key(device_id,bucket,role,interface_name)
);
alter table public.bandwidth_buckets enable row level security;
create policy owner_read on public.bandwidth_buckets for select to authenticated
 using(exists(select 1 from public.devices d where d.id=device_id and d.owner_id=(select auth.uid())));
grant select on public.bandwidth_buckets to authenticated;
grant all on public.bandwidth_buckets to service_role;
create trigger storage_accounting after insert or update or delete on public.bandwidth_buckets
 for each row execute function private.account_storage();

-- Existing owner_write duplicates the general owner_read SELECT policy.
drop policy owner_read on public.client_names;

create function private.accumulate_billing(p_samples public.metric_samples[]) returns void
language sql set search_path=pg_catalog,public,private as $$
 insert into public.bandwidth_buckets as a(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s,uncertain_intervals)
 with observations as (
  select s.device_id,s.effective_at as finish,i->>'role' as role,i->>'name' as interface_name,
   case when coalesce((i->>'reset')::bool,false) then null else (i->>'rx_delta')::numeric end rx,
   case when coalesce((i->>'reset')::bool,false) then null else (i->>'tx_delta')::numeric end tx,
   case when not coalesce((i->>'reset')::bool,false) then (i->>'elapsed_s')::float8 end elapsed
  from unnest(p_samples) s cross join lateral jsonb_array_elements(coalesce(s.interfaces,'[]')) i
  where i->>'role' in ('wan','usbwan') and length(i->>'name') between 1 and 32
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
      then (hi-lo)::float8*elapsed end),count(*) filter(where uncertain)
 from parts group by 1,2,3,4 order by 1,2,3,4
 on conflict(device_id,bucket,role,interface_name) do update set
 rx_bytes=case when a.rx_bytes is null and excluded.rx_bytes is null then null else coalesce(a.rx_bytes,0)+coalesce(excluded.rx_bytes,0) end,
 tx_bytes=case when a.tx_bytes is null and excluded.tx_bytes is null then null else coalesce(a.tx_bytes,0)+coalesce(excluded.tx_bytes,0) end,
 coverage_s=case when a.coverage_s is null and excluded.coverage_s is null then null else coalesce(a.coverage_s,0)+coalesce(excluded.coverage_s,0) end,
 uncertain_intervals=a.uncertain_intervals+excluded.uncertain_intervals
$$;
revoke execute on function private.accumulate_billing(public.metric_samples[]) from public,anon,authenticated;

-- Month-end clamping: day 31 is the last day in shorter months.
create function public.billing_usage(p_device_id uuid,p_as_of timestamptz default now()) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare cfg jsonb;zone_name text;billing_day int;month_start date;cycle_start date;cycle_end date;previous_start date;
 start_at timestamptz;end_at timestamptz;prev_at timestamptz;result jsonb;
begin
 select config into cfg from public.devices where id=p_device_id;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 if p_as_of is null or p_as_of>now()+interval '5 minutes' or p_as_of<now()-interval '400 days' then
  raise exception 'invalid billing date' using errcode='22023';end if;
 zone_name:=coalesce(cfg->>'billing_timezone','Asia/Kolkata');
 billing_day:=least(31,greatest(1,coalesce((cfg->>'billing_day')::int,1)));
 month_start:=date_trunc('month',p_as_of at time zone zone_name)::date;
 cycle_start:=month_start+least(billing_day,extract(day from (month_start+interval '1 month - 1 day'))::int)-1;
 if cycle_start>(p_as_of at time zone zone_name)::date then month_start:=(month_start-interval '1 month')::date;end if;
 cycle_start:=month_start+least(billing_day,extract(day from (month_start+interval '1 month - 1 day'))::int)-1;
 cycle_end:=(month_start+interval '1 month')::date+least(billing_day,extract(day from (month_start+interval '2 months - 1 day'))::int)-1;
 previous_start:=(month_start-interval '1 month')::date+least(billing_day,extract(day from (month_start-interval '1 day'))::int)-1;
 start_at:=cycle_start::timestamp at time zone zone_name;
 end_at:=cycle_end::timestamp at time zone zone_name;
 prev_at:=previous_start::timestamp at time zone zone_name;
 -- Whole aligned buckets are exact sums of observed deltas. For an unusual
 -- timezone offset crossing a quarter-hour boundary, apportion the edge
 -- bucket and explicitly mark that estimate. Current open buckets are NOT
 -- prorated: they contain only observations accepted so far.
 with windows(label,lo,hi) as (values ('current',start_at,end_at),('previous',prev_at,start_at)),
 portions as (
  select w.label,b.role,b.bucket,b.rx_bytes,b.tx_bytes,b.coverage_s,b.uncertain_intervals,
   extract(epoch from least(b.bucket+interval '15 minutes',w.hi)-greatest(b.bucket,w.lo))::numeric/900 as fraction
  from windows w join public.bandwidth_buckets b on b.device_id=p_device_id
   and b.bucket>=w.lo-interval '15 minutes' and b.bucket<w.hi
   and b.bucket+interval '15 minutes'>w.lo and b.bucket<=p_as_of
 ), totals as (
  select label,role,sum(round(rx_bytes*fraction)) rx_bytes,sum(round(tx_bytes*fraction)) tx_bytes,
   sum(coverage_s*fraction::float8) coverage_s,sum(uncertain_intervals)+count(*) filter(where fraction<>1) uncertain_intervals,
   min(bucket) first_bucket,max(bucket) last_bucket
  from portions group by 1,2
 )
 select jsonb_object_agg(w.label,coalesce((select jsonb_agg(to_jsonb(t)-'label' order by role) from totals t where t.label=w.label),'[]'::jsonb))
 into result from windows w;
 return result||jsonb_build_object('timezone',zone_name,'cycle_start',cycle_start,'cycle_end',cycle_end,'previous_start',previous_start,'as_of',p_as_of);
end $$;
revoke execute on function public.billing_usage(uuid,timestamptz) from public,anon;
grant execute on function public.billing_usage(uuid,timestamptz) to authenticated,service_role;

create or replace function private.accumulate_batch(p_samples public.metric_samples[]) returns void language plpgsql set search_path=pg_catalog,public,private as $$
begin
 if cardinality(p_samples)=0 then return;end if;
 insert into public.metric_rollups as a(
  device_id,resolution_s,bucket,sample_count,cpu_min,cpu_max,cpu_sum,cpu_count,
  mem_available_min,mem_available_max,mem_available_sum,mem_available_count,
  temp_min,temp_max,temp_sum,temp_count,rx_bytes,tx_bytes,coverage_s,rx_delta_count,tx_delta_count
 )
 select s.device_id,r,to_timestamp(floor(extract(epoch from s.effective_at)/r)*r),count(*),
 min(s.cpu_pct),max(s.cpu_pct),sum(s.cpu_pct),count(s.cpu_pct),
 min(s.mem_available_kb),max(s.mem_available_kb),sum(s.mem_available_kb),count(s.mem_available_kb),
 min(s.temp_c),max(s.temp_c),sum(s.temp_c),count(s.temp_c),
 sum(s.rx_bytes_delta),sum(s.tx_bytes_delta),
 sum(case when s.rx_bytes_delta is not null or s.tx_bytes_delta is not null then s.elapsed_s end),
 count(s.rx_bytes_delta),count(s.tx_bytes_delta)
 from unnest(p_samples) s cross join unnest(array[60,900,3600,86400]) resolutions(r)
 group by 1,2,3
 order by 1,2,3
 on conflict(device_id,resolution_s,bucket) do update set
 sample_count=a.sample_count+excluded.sample_count,
 rx_delta_count=a.rx_delta_count+excluded.rx_delta_count,tx_delta_count=a.tx_delta_count+excluded.tx_delta_count,
 cpu_min=least(a.cpu_min,excluded.cpu_min),cpu_max=greatest(a.cpu_max,excluded.cpu_max),
 cpu_sum=case when a.cpu_sum is null and excluded.cpu_sum is null then null else coalesce(a.cpu_sum,0)+coalesce(excluded.cpu_sum,0) end,cpu_count=a.cpu_count+excluded.cpu_count,
 mem_available_min=least(a.mem_available_min,excluded.mem_available_min),mem_available_max=greatest(a.mem_available_max,excluded.mem_available_max),
 mem_available_sum=case when a.mem_available_sum is null and excluded.mem_available_sum is null then null else coalesce(a.mem_available_sum,0)+coalesce(excluded.mem_available_sum,0) end,mem_available_count=a.mem_available_count+excluded.mem_available_count,
 temp_min=least(a.temp_min,excluded.temp_min),temp_max=greatest(a.temp_max,excluded.temp_max),
 temp_sum=case when a.temp_sum is null and excluded.temp_sum is null then null else coalesce(a.temp_sum,0)+coalesce(excluded.temp_sum,0) end,temp_count=a.temp_count+excluded.temp_count,
 rx_bytes=case when a.rx_bytes is null and excluded.rx_bytes is null then null else coalesce(a.rx_bytes,0)+coalesce(excluded.rx_bytes,0) end,
 tx_bytes=case when a.tx_bytes is null and excluded.tx_bytes is null then null else coalesce(a.tx_bytes,0)+coalesce(excluded.tx_bytes,0) end,
 coverage_s=case when a.coverage_s is null and excluded.coverage_s is null then null else coalesce(a.coverage_s,0)+coalesce(excluded.coverage_s,0) end;

 perform private.accumulate_billing(p_samples);
end $$;

create or replace function private.maintenance_impl(p_force_retention boolean) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d public.devices;r public.alert_rules;prev timestamptz;started timestamptz:=clock_timestamp();n int;deleted int:=0;cycle date;usage numeric;prev_retention timestamptz;run_retention boolean;
begin
 if not pg_try_advisory_xact_lock(628193751) then return '{"skipped":true}'::jsonb;end if;
 select last_run_at,last_retention_at into prev,prev_retention from private.maintenance_state where singleton for update;
 run_retention:=p_force_retention or prev_retention is null or prev_retention<=now()-interval '5 minutes'
  or exists(select 1 from private.storage_budget where singleton and live_bytes>=335544320);
 for d in select * from public.devices where revoked_at is null loop
  perform private.set_alert(d.id,'offline',coalesce(d.last_seen_at,d.created_at)<now()-make_interval(secs=>greatest(120,coalesce((d.config->>'upload_interval')::int,60)*3)),'Router has stopped sending telemetry','critical');
  perform private.set_alert(d.id,'cloud_gap',prev is not null and prev<now()-interval '5 minutes','Cloud maintenance was delayed; the outage may affect multiple devices','warning');
  -- Thresholds evaluate every new latest sample at ingest, never infer sustained load
  -- from wall time while the router is quiet. Maintenance closes disabled rules.
  for r in select * from public.alert_rules where device_id=d.id and not enabled loop
   perform private.set_alert(d.id,r.id::text,false,'Rule disabled');
   delete from private.alert_state where rule_id=r.id;
  end loop;
  if coalesce((d.config->>'monthly_quota_gb')::numeric,0)>0 then
   select sum(coalesce((v->>'rx_bytes')::numeric,0)+coalesce((v->>'tx_bytes')::numeric,0))
    into usage from jsonb_array_elements(public.billing_usage(d.id,now())->'current') v;
   perform private.set_alert(d.id,'monthly_quota',coalesce(usage,0)>=(d.config->>'monthly_quota_gb')::numeric*1000000000,'Configured monthly Internet traffic quota reached');
  else perform private.set_alert(d.id,'monthly_quota',false,'Quota disabled');end if;
 end loop;
 if run_retention then
 -- Bounded batches avoid a single maintenance transaction deleting an unbounded backlog.
 with doomed as materialized (
  select s.device_id,s.boot_id,s.seq from public.metric_samples s join public.devices retention_device on retention_device.id=s.device_id
  where s.received_at<now()-make_interval(days=>least(7,greatest(1,coalesce((retention_device.config->>'retention_raw_days')::int,3)))) order by s.received_at limit 5000),
 watermarks as (update public.boot_sessions b set discarded_through_seq=greatest(b.discarded_through_seq,x.seq) from (select device_id,boot_id,max(seq) seq from doomed group by device_id,boot_id)x where b.device_id=x.device_id and b.boot_id=x.boot_id)
 delete from public.metric_samples where(device_id,boot_id,seq) in(select device_id,boot_id,seq from doomed);
 get diagnostics n=row_count;deleted:=deleted+n;
 with doomed as materialized (select s.id,s.device_id,s.boot_id,s.seq from public.system_logs s join public.devices retention_device on retention_device.id=s.device_id
 where s.received_at<now()-make_interval(days=>least(30,greatest(1,coalesce((retention_device.config->>'retention_logs_days')::int,7)))) order by s.received_at limit 5000),
 watermarks as (update public.boot_sessions b set discarded_log_through_seq=greatest(b.discarded_log_through_seq,x.seq) from (select device_id,boot_id,max(seq) seq from doomed group by device_id,boot_id)x where b.device_id=x.device_id and b.boot_id=x.boot_id)
 delete from public.system_logs where id in(select id from doomed);
 get diagnostics n=row_count;deleted:=deleted+n;
 -- Hard per-device caps protect against log storms, separate from age retention.
 with doomed as materialized (select id,device_id,boot_id,seq from(select id,device_id,boot_id,seq,row_number() over(partition by device_id order by received_at desc,id desc) rn from public.system_logs)x where rn>10000 limit 5000),
 watermarks as (update public.boot_sessions b set discarded_log_through_seq=greatest(b.discarded_log_through_seq,x.seq) from (select device_id,boot_id,max(seq) seq from doomed group by device_id,boot_id)x where b.device_id=x.device_id and b.boot_id=x.boot_id)
 delete from public.system_logs where id in(select id from doomed);
 get diagnostics n=row_count;deleted:=deleted+n;
 with doomed as materialized (select device_id,boot_id,seq from(select device_id,boot_id,seq,row_number() over(partition by device_id order by received_at desc,seq desc) rn from public.metric_samples)x where rn>30000 limit 5000),
 watermarks as (update public.boot_sessions b set discarded_through_seq=greatest(b.discarded_through_seq,x.seq) from (select device_id,boot_id,max(seq) seq from doomed group by device_id,boot_id)x where b.device_id=x.device_id and b.boot_id=x.boot_id)
 delete from public.metric_samples where(device_id,boot_id,seq) in(select device_id,boot_id,seq from doomed);
 get diagnostics n=row_count;deleted:=deleted+n;
 -- Delete trigger preserves object paths in an outbox for Storage API cleanup.
 delete from public.diagnostics where id in(select id from(select id,object_path,created_at,row_number() over(partition by device_id order by created_at desc) rn from public.diagnostics)x where (created_at<now()-interval '7 days' or rn>50) limit 1000);
 get diagnostics n=row_count;deleted:=deleted+n;
 delete from public.metric_rollups where (device_id,resolution_s,bucket) in(select device_id,resolution_s,bucket from public.metric_rollups where bucket<now()-case resolution_s when 60 then interval '30 days' when 900 then interval '180 days' when 3600 then interval '365 days' else interval '400 days' end order by bucket limit 5000);
 delete from public.bandwidth_buckets where (device_id,bucket,role,interface_name) in(select device_id,bucket,role,interface_name from public.bandwidth_buckets where bucket<now()-interval '400 days' order by bucket limit 5000);
 delete from public.bandwidth_daily where (device_id,day,interface_name,role) in(select device_id,day,interface_name,role from public.bandwidth_daily where day<current_date-730 order by day limit 5000);
 delete from private.ingest_batches where (device_id,batch_id) in(select device_id,batch_id from private.ingest_batches where received_at<now()-interval '8 days' limit 5000);
 delete from public.enrollment_tokens where id in(select id from public.enrollment_tokens where expires_at<now()-interval '1 day' limit 1000);
 delete from public.alerts where id in(select id from public.alerts where resolved_at<now()-interval '90 days' limit 1000);
 delete from private.notification_queue where id in(select id from private.notification_queue where delivered_at<now()-interval '7 days' or created_at<now()-interval '30 days' limit 1000);
 end if;
 update private.maintenance_state set last_run_at=now(),last_retention_at=case when run_retention then now() else last_retention_at end,last_duration_ms=extract(epoch from clock_timestamp()-started)*1000 where singleton;
 return jsonb_build_object('deleted',deleted,'completed_at',now(),'retention_ran',run_retention);
end $$;

-- Return bounded, timezone-aware per-interface daily totals from the same ledger.
-- No second daily aggregate is maintained for newly accepted samples.
create function public.billing_daily(p_device_id uuid,p_from date,p_through date)
returns table(device_id uuid,day date,interface_name text,role text,rx_bytes numeric,tx_bytes numeric,coverage_s double precision,uncertain_intervals bigint)
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare zone_name text;
begin
 select coalesce(config->>'billing_timezone','Asia/Kolkata') into zone_name from public.devices where id=p_device_id;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 if p_from is null or p_through is null or p_through<p_from or p_through-p_from>400 then
  raise exception 'invalid daily range' using errcode='22023';end if;
 return query with windows as (
  select d::date as local_day,d::timestamp at time zone zone_name as lo,
   (d::date+1)::timestamp at time zone zone_name as hi
  from generate_series(p_from::timestamp,p_through::timestamp,interval '1 day') d
 ), portions as (
  select w.local_day,b.interface_name,b.role,b.rx_bytes,b.tx_bytes,b.coverage_s,b.uncertain_intervals,
   extract(epoch from least(b.bucket+interval '15 minutes',w.hi)-greatest(b.bucket,w.lo))::numeric/900 as fraction
  from windows w join public.bandwidth_buckets b on b.device_id=p_device_id
    and b.bucket>=w.lo-interval '15 minutes' and b.bucket<w.hi and b.bucket+interval '15 minutes'>w.lo
 )
 select p_device_id,p.local_day,p.interface_name,p.role,sum(round(p.rx_bytes*p.fraction)),sum(round(p.tx_bytes*p.fraction)),
  sum(p.coverage_s*p.fraction::float8),(sum(p.uncertain_intervals)+count(*) filter(where p.fraction<>1))::bigint
 from portions p group by 1,2,3,4 order by 2 desc,3,4;
end $$;
revoke execute on function public.billing_daily(uuid,date,date) from public,anon;
grant execute on function public.billing_daily(uuid,date,date) to authenticated,service_role;

-- Keep internal single-sample test/maintenance callers consistent with the modern path.
create or replace function private.accumulate_sample(s public.metric_samples) returns void
language sql set search_path=pg_catalog,public,private as $$ select private.accumulate_batch(array[s]) $$;

alter table public.devices alter column config set default '{"sample_interval":10,"upload_interval":60,"wifi_interval":30,"process_interval":60,"detail_interval":300,"buffer_kb":2048,"logs_enabled":true,"log_severity":5,"privacy_addresses":false,"diagnostics_enabled":false,"retention_raw_days":3,"retention_logs_days":7,"monthly_quota_gb":0,"billing_day":1,"billing_timezone":"Asia/Kolkata"}'::jsonb;
