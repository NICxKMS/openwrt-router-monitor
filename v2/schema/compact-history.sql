-- Fixed, low-cardinality rich telemetry projections. No raw detail expansion.
create function monitor_v2.bounded_number(v jsonb, lo numeric, hi numeric)
returns double precision language sql immutable security invoker set search_path=pg_catalog strict as $$
select case when jsonb_typeof(v)='number' then
  case when (v#>>'{}')::numeric between lo and hi then (v#>>'{}')::float8 end end
$$;
create function monitor_v2.bounded_count(v jsonb) returns double precision language sql immutable security invoker set search_path=pg_catalog strict as $$
select case when jsonb_typeof(v)='number' then
 case when (v#>>'{}')::numeric=trunc((v#>>'{}')::numeric) then monitor_v2.bounded_number(v,0,9007199254740991) end end
$$;
create function monitor_v2.safe_array(v jsonb,max_count int) returns jsonb language sql immutable security invoker set search_path=pg_catalog as $$
select case when jsonb_typeof(v)='array' then case when jsonb_array_length(v)<=max_count then v else '[]'::jsonb end else '[]'::jsonb end
$$;
create function monitor_v2.rich_history_gauges(sc int, st int, d jsonb)
returns table(gauge double precision,secondary double precision) language sql immutable security invoker set search_path=pg_catalog as $$
select
 case when st not in (1,2) then null
 when sc=4 then (select case when count(*)=1 then max(monitor_v2.bounded_number(x->'avg10',0,100)) end from jsonb_array_elements(monitor_v2.safe_array(d#>'{memory_activity,psi}',5)) x where x->>'resource'='memory' and x->>'scope'='some')
 when sc=6 and d#>'{connectivity,ipv4,available}'='true'::jsonb and d#>'{connectivity,ipv4,reachable}'='true'::jsonb then monitor_v2.bounded_number(d#>'{connectivity,ipv4,latency_ms}',0,9007199254740991)
 when sc=7 and d#>'{wifi,available}'='true'::jsonb then (select min(monitor_v2.bounded_number(x->'signal_avg_dbm',-200,0)) from jsonb_array_elements(monitor_v2.safe_array(d#>'{wifi,radios}',4)) x where x->'stations_available'='true'::jsonb and (not (x?'signal_samples') or monitor_v2.bounded_count(x->'signal_samples')>0))
 when sc=8 and d->>'qdisc_status'='observed' then (select max(monitor_v2.bounded_number(x->'max_tin_peak_delay_ms',0,9007199254740991)) from jsonb_array_elements(monitor_v2.safe_array(d->'qdiscs',12)) x where x->>'kind'='cake')
 when sc=12 then monitor_v2.bounded_count(d#>'{firewall,conntrack_count}')
 end,
 case when st not in (1,2) then null
 when sc=4 then (select case when count(*)=1 then max(monitor_v2.bounded_number(x->'avg10',0,100)) end from jsonb_array_elements(monitor_v2.safe_array(d#>'{memory_activity,psi}',5)) x where x->>'resource'='memory' and x->>'scope'='full')
 when sc=6 and d#>'{connectivity,ipv4,available}'='true'::jsonb then case d#>'{connectivity,ipv4,reachable}' when 'true'::jsonb then 100::float8 when 'false'::jsonb then 0::float8 end
 when sc=7 and d#>'{wifi,available}'='true'::jsonb then (select max(monitor_v2.bounded_number(x#>'{survey,interval_busy_pct}',0,100)) from jsonb_array_elements(monitor_v2.safe_array(d#>'{wifi,radios}',4)) x where monitor_v2.bounded_number(x#>'{survey,window_s}',0,1800)>0)
 when sc=8 and d->>'qdisc_status'='observed' then (select max(monitor_v2.bounded_number(x->'max_tin_avg_delay_ms',0,9007199254740991)) from jsonb_array_elements(monitor_v2.safe_array(d->'qdiscs',12)) x where x->>'kind'='cake')
 when sc=12 then 100*monitor_v2.bounded_count(d#>'{firewall,conntrack_count}')/nullif(monitor_v2.bounded_count(d#>'{firewall,conntrack_max}'),0)
 end
$$;

revoke execute on function monitor_v2.bounded_number(jsonb,numeric,numeric),monitor_v2.bounded_count(jsonb),monitor_v2.safe_array(jsonb,int),monitor_v2.rich_history_gauges(int,int,jsonb) from public,anon,authenticated;
grant execute on function monitor_v2.bounded_number(jsonb,numeric,numeric),monitor_v2.bounded_count(jsonb),monitor_v2.safe_array(jsonb,int),monitor_v2.rich_history_gauges(int,int,jsonb) to service_role;

-- Calendar rollups use UTC boundaries. Weeks are ISO Monday weeks;
-- months and years are actual calendar intervals, never 30/365-day bins.
create function monitor_v2.tier_span(p_resolution text) returns interval
language sql immutable strict security invoker set search_path=pg_catalog as $$
 select case p_resolution when 'hour' then interval '1 hour' when 'day' then interval '1 day'
 when 'week' then interval '1 week' when 'month' then interval '1 month' when 'year' then interval '1 year' end
$$;
create function monitor_v2.tier_bucket_end(p_resolution text,p_bucket timestamptz) returns timestamptz
language sql immutable strict security invoker set search_path=pg_catalog as $$
 select ((p_bucket at time zone 'UTC')+monitor_v2.tier_span(p_resolution)) at time zone 'UTC'
$$;
create function monitor_v2.tier_cutoff(p_resolution text,p_as_of timestamptz) returns timestamptz
language sql immutable strict security invoker set search_path=pg_catalog as $$
 select ((p_as_of at time zone 'UTC')-case p_resolution
 when 'hour' then interval '30 days' when 'day' then interval '180 days'
 when 'week' then interval '2 years' when 'month' then interval '5 years'
 when 'year' then interval '10 years' end) at time zone 'UTC'
$$;
revoke execute on function monitor_v2.tier_span(text),monitor_v2.tier_bucket_end(text,timestamptz),monitor_v2.tier_cutoff(text,timestamptz) from public,anon;
grant execute on function monitor_v2.tier_span(text),monitor_v2.tier_bucket_end(text,timestamptz),monitor_v2.tier_cutoff(text,timestamptz) to authenticated,service_role;
-- Core aggregate rollups retain valid counts, extrema and exact bytes.
-- Buckets use effective observation end times; interval duration is reported
-- coverage, not a claim of unique wall-clock coverage or billing attribution.
create table monitor_v2.metric_rollups (
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 stream_id smallint not null check(stream_id in (1,2,3,4,5,6,7,8,12)),
 resolution text not null check(resolution in ('hour','day','week','month','year')),
 bucket timestamptz not null,commit_revision bigint not null,
 sample_count integer not null check(sample_count>=0),
 valid_status_count integer not null check(valid_status_count between 0 and sample_count),
 gauge_min double precision,gauge_max double precision,gauge_sum double precision not null,
 gauge_count integer not null check(gauge_count between 0 and sample_count),
 secondary_min double precision,secondary_max double precision,secondary_sum double precision not null,
 secondary_count integer not null check(secondary_count between 0 and sample_count),
 cpu_duration_ms bigint not null,cpu_weighted_sum double precision not null,
 rx_sum numeric not null,tx_sum numeric not null,rx_count integer not null,tx_count integer not null,
 rx_interval_ms bigint not null,tx_interval_ms bigint not null,
 primary key(device_id,stream_id,resolution,bucket)
);
alter table monitor_v2.metric_rollups enable row level security;
revoke all on monitor_v2.metric_rollups from public,anon,authenticated,service_role;
grant select on monitor_v2.metric_rollups to authenticated;
grant select,insert,update,delete on monitor_v2.metric_rollups to service_role;
create policy rollups_owner on monitor_v2.metric_rollups for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=metric_rollups.device_id));

create function monitor_v2.accumulate_rollups(p_device uuid,p_receipt bigint) returns void
language sql security invoker set search_path=pg_catalog as $$
 with accepted as materialized (
  select o.* from monitor_v2.observations o
  where receipt_key=p_receipt and stream_id in (1,2,3,4,5,6,7,8,12)
 ), samples as materialized (
  select o.*,
   case stream_id when 1 then cpu_pct when 2 then mem_available_kb::float8 when 5 then temp_c end gauge,
   case stream_id when 1 then load1 when 2 then 100*(1-mem_available_kb::float8/nullif(mem_total_kb,0)) end secondary,
   source_ms-interval_start_ms duration_ms
  from accepted o where stream_id in (1,2,3,5)
  union all
  select o.*,g.gauge,g.secondary,source_ms-interval_start_ms
  from accepted o left join monitor_v2.observation_blocks b on b.id=o.receipt_key
  cross join lateral monitor_v2.rich_history_gauges(o.stream_id,o.status,b.items->o.detail_offset) g
  where o.stream_id in (4,6,7,8,12)
 )
 insert into monitor_v2.metric_rollups(device_id,stream_id,resolution,bucket,commit_revision,sample_count,valid_status_count,
  gauge_min,gauge_max,gauge_sum,gauge_count,secondary_min,secondary_max,secondary_sum,secondary_count,
  cpu_duration_ms,cpu_weighted_sum,rx_sum,tx_sum,rx_count,tx_count,rx_interval_ms,tx_interval_ms)
 select p_device,stream_id,r,date_trunc(r,effective_at,'UTC'),p_receipt,
  count(*)::int,count(*) filter(where status=1)::int,
  min(gauge),max(gauge),coalesce(sum(gauge),0),count(gauge)::int,
  min(secondary),max(secondary),coalesce(sum(secondary),0),count(secondary)::int,
  coalesce(sum(duration_ms) filter(where cpu_pct is not null),0)::bigint,
  coalesce(sum(cpu_pct*duration_ms) filter(where cpu_pct is not null),0),
  coalesce(sum(rx_bytes_delta),0),coalesce(sum(tx_bytes_delta),0),count(rx_bytes_delta)::int,count(tx_bytes_delta)::int,
  coalesce(sum(duration_ms) filter(where rx_bytes_delta is not null),0)::bigint,
  coalesce(sum(duration_ms) filter(where tx_bytes_delta is not null),0)::bigint
 from samples cross join (values('hour'),('day'),('week'),('month'),('year')) resolutions(r)
 group by stream_id,r,date_trunc(r,effective_at,'UTC')
 on conflict(device_id,stream_id,resolution,bucket) do update set
 commit_revision=excluded.commit_revision,
 sample_count=metric_rollups.sample_count+excluded.sample_count,
 valid_status_count=metric_rollups.valid_status_count+excluded.valid_status_count,
 gauge_min=least(metric_rollups.gauge_min,excluded.gauge_min),gauge_max=greatest(metric_rollups.gauge_max,excluded.gauge_max),
 gauge_sum=metric_rollups.gauge_sum+excluded.gauge_sum,gauge_count=metric_rollups.gauge_count+excluded.gauge_count,
 secondary_min=least(metric_rollups.secondary_min,excluded.secondary_min),secondary_max=greatest(metric_rollups.secondary_max,excluded.secondary_max),
 secondary_sum=metric_rollups.secondary_sum+excluded.secondary_sum,secondary_count=metric_rollups.secondary_count+excluded.secondary_count,
 cpu_duration_ms=metric_rollups.cpu_duration_ms+excluded.cpu_duration_ms,cpu_weighted_sum=metric_rollups.cpu_weighted_sum+excluded.cpu_weighted_sum,
 rx_sum=metric_rollups.rx_sum+excluded.rx_sum,tx_sum=metric_rollups.tx_sum+excluded.tx_sum,
 rx_count=metric_rollups.rx_count+excluded.rx_count,tx_count=metric_rollups.tx_count+excluded.tx_count,
 rx_interval_ms=metric_rollups.rx_interval_ms+excluded.rx_interval_ms,tx_interval_ms=metric_rollups.tx_interval_ms+excluded.tx_interval_ms
$$;
revoke execute on function monitor_v2.accumulate_rollups(uuid,bigint) from public,anon,authenticated;
grant execute on function monitor_v2.accumulate_rollups(uuid,bigint) to service_role;

-- Raw history supports frozen-revision keyset pagination and late-history
-- delta reads. Owner-visible detail reads are a separate bounded endpoint.
create function monitor_v2.raw_history(p_device uuid,p_stream text,p_from timestamptz,p_to timestamptz,
 p_limit integer default 1000,p_since bigint default null,p_snapshot bigint default null,p_epoch bigint default null,
 p_after_at timestamptz default null,p_after_producer bigint default null,p_after_seq bigint default null,p_generation bigint default null) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare sc smallint:=monitor_v2.stream_code(p_stream); current_revision bigint; current_epoch bigint; generation bigint; snap bigint; result jsonb;
begin
 if sc is null or p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_from>=p_to or p_to-p_from>(case when sc in (19,20,21) then interval '7 days' else interval '3 days' end)
  or p_limit is null or p_limit not between 1 and 2160
  or (p_since is not null and p_since<0)
  or ((p_since is not null or p_snapshot is not null) and p_epoch is null)
  or (p_after_at is not null and (not isfinite(p_after_at) or p_after_at<p_from or p_after_at>=p_to or p_after_producer<=0 or p_after_seq<0))
  or ((p_after_at is not null or p_after_producer is not null or p_after_seq is not null)
      and (p_after_at is null or p_after_producer is null or p_after_seq is null or p_snapshot is null or p_epoch is null))
  then raise exception 'invalid history request' using errcode='22023';end if;
 select commit_revision,retention_epoch,active_producer_key into current_revision,current_epoch,generation from monitor_v2.device_live where device_id=p_device;
 if not found then raise exception 'device not owned or not registered' using errcode='42501';end if;
 snap:=coalesce(p_snapshot,current_revision);
 if (p_generation is not null and p_generation<>generation) or (p_epoch is not null and p_epoch<>current_epoch) or snap<0 or snap>current_revision or (p_since is not null and p_since>snap)
 then return jsonb_build_object('reset_required',true,'revision',current_revision::text,'retention_epoch',current_epoch::text,'generation',generation::text);end if;
 with page as materialized (
  select o.producer_key,o.seq,o.source_ms,o.interval_start_ms,o.effective_at,o.observed_at,o.clock_quality,o.status,
   o.policy_revision,o.receipt_key,o.cpu_pct,o.load1,o.mem_total_kb,o.mem_available_kb,o.temp_c,o.rx_bytes_delta,o.tx_bytes_delta,o.detail_offset
  from monitor_v2.producers p join monitor_v2.observations o on o.producer_key=p.id
  where p.device_id=p_device and o.stream_id=sc and o.effective_at>=p_from and o.effective_at<p_to
   and o.receipt_key<=snap and (p_since is null or o.receipt_key>p_since)
   and (p_after_at is null or (o.effective_at,o.producer_key,o.seq)>(p_after_at,p_after_producer,p_after_seq))
  order by o.effective_at,o.producer_key,o.seq limit p_limit+1
 ), visible as materialized (select * from page order by effective_at,producer_key,seq limit p_limit)
 select jsonb_build_object('reset_required',false,'revision',snap::text,'retention_epoch',current_epoch::text,'generation',generation::text,
  'stream',p_stream,'from',p_from,'to',p_to,'has_more',(select count(*)>p_limit from page),
  'rows',coalesce(jsonb_agg(jsonb_build_object('producer_key',producer_key::text,'seq',seq,'source_ms',source_ms,
    'interval_start_ms',interval_start_ms,'effective_at',effective_at,'observed_at',observed_at,'clock_quality',clock_quality,
    'status',status,'policy_revision',policy_revision,'revision',receipt_key::text,
    'event',case when sc in (19,20) then (select b.items->visible.detail_offset from monitor_v2.observation_blocks b where b.id=visible.receipt_key) end,
    'values',case sc when 1 then jsonb_build_object('cpu_pct',cpu_pct,'load1',load1)
     when 2 then jsonb_build_object('mem_total_kb',mem_total_kb,'mem_available_kb',mem_available_kb)
     when 3 then jsonb_build_object('rx_bytes_delta',rx_bytes_delta::text,'tx_bytes_delta',tx_bytes_delta::text)
     when 5 then jsonb_build_object('temp_c',temp_c) end)
   order by effective_at,producer_key,seq),'[]'::jsonb),
  'cursor',(select jsonb_build_object('at',effective_at,'producer',producer_key::text,'seq',seq)
   from visible order by effective_at desc,producer_key desc,seq desc limit 1))
 into result from visible;
 return result;
end $$;
revoke execute on function monitor_v2.raw_history(uuid,text,timestamptz,timestamptz,integer,bigint,bigint,bigint,timestamptz,bigint,bigint,bigint) from public,anon;
grant execute on function monitor_v2.raw_history(uuid,text,timestamptz,timestamptz,integer,bigint,bigint,bigint,timestamptz,bigint,bigint,bigint) to authenticated,service_role;

-- Rollup delta queries return a bounded, single snapshot. No pagination of
-- mutable historical aggregates: clients must choose a suitable resolution.
create function monitor_v2.rollup_history(p_device uuid,p_stream text,p_resolution text,p_from timestamptz,p_to timestamptz,p_since bigint default null,p_epoch bigint default null,p_generation bigint default null,p_rollup_epoch bigint default null) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare sc smallint:=monitor_v2.stream_code(p_stream);rev bigint;ep bigint;rep bigint;generation bigint;result jsonb; retained_from timestamptz;
begin
 if sc is null or sc not in (1,2,3,4,5,6,7,8,12) or p_resolution is null or p_resolution not in ('hour','day','week','month','year')
  or p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_from>=p_to or p_to-p_from>interval '12 years'
  or p_from is distinct from date_trunc(p_resolution,p_from,'UTC')
  or p_to is distinct from date_trunc(p_resolution,p_to,'UTC')
  or (p_since is not null and p_epoch is null)
  or (p_rollup_epoch is not null and (p_generation is null or p_since is null or p_epoch is null))
  then raise exception 'invalid aligned rollup range' using errcode='22023';end if;
 select commit_revision,retention_epoch,rollup_epoch,active_producer_key into rev,ep,rep,generation from monitor_v2.device_live where device_id=p_device;
 if not found then raise exception 'device not owned or not registered' using errcode='42501';end if;
 -- Generation fences device replacement and, conservatively, producer changes.
 -- The rollup-specific epoch advances on ANY rollup deletion or explicit
 -- history erase; a matching epoch permits reuse after unrelated raw
 -- retention only. Legacy/global callers still require the global epoch.
 if (p_generation is not null and p_generation<>generation)
  or (p_rollup_epoch is not null and p_rollup_epoch<>rep)
  or (p_epoch is not null and (p_epoch<0 or p_epoch>ep or (p_epoch<>ep and p_rollup_epoch is null)))
  or (p_since is not null and (p_since<0 or p_since>rev))
 then return jsonb_build_object('reset_required',true,'revision',rev::text,'retention_epoch',ep::text,'generation',generation::text,'rollup_epoch',rep::text);end if;
 retained_from:=date_trunc(p_resolution,monitor_v2.tier_cutoff(p_resolution,statement_timestamp()),'UTC');
 if (select count(*) from (select 1 from generate_series(p_from at time zone 'UTC',p_to at time zone 'UTC',monitor_v2.tier_span(p_resolution)) g limit 2162) bounded)>2161 then
  raise exception 'history range exceeds point limit' using errcode='22023';end if;
 select jsonb_build_object('reset_required',false,'revision',rev::text,'retention_epoch',ep::text,'generation',generation::text,'rollup_epoch',rep::text,
  'stream',p_stream,'resolution',p_resolution,'from',p_from,'to',p_to,'retention_floor',retained_from,'range_truncated',p_from<retained_from,
  'rows',coalesce(jsonb_agg(r order by r.bucket),'[]'::jsonb)) into result
 from (
  select bucket,monitor_v2.tier_bucket_end(resolution,bucket) bucket_end,commit_revision::text revision,sample_count,
   valid_status_count,gauge_min min,gauge_max max,gauge_sum/nullif(gauge_count,0) mean,gauge_count count,
   secondary_min,secondary_max,secondary_sum/nullif(secondary_count,0) secondary_mean,secondary_count,
   cpu_duration_ms cpu_window_ms,cpu_weighted_sum/nullif(cpu_duration_ms,0) cpu_interval_mean,
   case when rx_count>0 then rx_sum::text end rx_bytes,case when tx_count>0 then tx_sum::text end tx_bytes,
   rx_count,tx_count,rx_interval_ms rx_reported_interval_ms,tx_interval_ms tx_reported_interval_ms
  from monitor_v2.metric_rollups where device_id=p_device and stream_id=sc and resolution=p_resolution
   and bucket>=greatest(p_from,retained_from) and bucket<p_to and (p_since is null or commit_revision>p_since)
 ) r;
 return result;
end $$;
revoke execute on function monitor_v2.rollup_history(uuid,text,text,timestamptz,timestamptz,bigint,bigint,bigint,bigint) from public,anon;
grant execute on function monitor_v2.rollup_history(uuid,text,text,timestamptz,timestamptz,bigint,bigint,bigint,bigint) to authenticated,service_role;

-- Manual bounded owner history projection. Reuse the raw history fences;
-- only join detail blocks for the capped page.
create function monitor_v2.selected_detail_history(
 p_device uuid,p_stream text,p_selectors jsonb,p_from timestamptz,p_to timestamptz,
 p_limit integer default 120,p_snapshot bigint default null,p_epoch bigint default null,
 p_after_at timestamptz default null,p_after_producer bigint default null,p_after_seq bigint default null,p_generation bigint default null)
 returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare page jsonb; projected jsonb; sc smallint; s jsonb; selector_name text;
begin
 if p_stream is null or p_stream not in ('process_memory','sqm') or p_limit is null or p_limit not between 1 and 240
  or p_selectors is null or jsonb_typeof(p_selectors)<>'array' or octet_length(p_selectors::text)>1024
  or ((p_snapshot is not null or p_epoch is not null or p_after_at is not null or p_after_producer is not null or p_after_seq is not null) and p_generation is null)
 then raise exception 'invalid selected history request' using errcode='22023';end if;
 if jsonb_array_length(p_selectors) not between 1 and 2
  or (select count(distinct x) from jsonb_array_elements(p_selectors) x)<>jsonb_array_length(p_selectors)
 then raise exception 'invalid selected history selectors' using errcode='22023';end if;
 for s in select value from jsonb_array_elements(p_selectors) loop
  if p_stream='process_memory' then
   if jsonb_typeof(s)<>'string' or s#>>'{}' !~ '^[A-Za-z0-9_.+@-]{1,80}$' or s#>>'{}' in ('.','..')
   then raise exception 'invalid selected service' using errcode='22023';end if;
   selector_name:=s#>>'{}';
  else
   if jsonb_typeof(s)<>'object' then raise exception 'invalid selected queue' using errcode='22023';end if;
   if (select count(*) from jsonb_object_keys(s))<>4
     or not coalesce(jsonb_typeof(s->'interface')='string' and s->>'interface'~'^[A-Za-z0-9_.:-]{1,32}$' and s->>'interface' not in ('.','..')
       and jsonb_typeof(s->'handle')='string' and s->>'handle'~'^[0-9a-fA-F]{1,8}:$'
       and s->>'kind' in ('cake','fq_codel') and s->>'attachment' in ('root','parent','unknown'),false)
   then raise exception 'invalid selected queue' using errcode='22023';end if;
   selector_name:=s->>'interface';
  end if;
  -- Match the shared safeName redaction boundary on the restricted
  -- ASCII alphabets above. Do not echo identifiers that would be redacted.
  if selector_name collate "C" ~* '\m(nxd_|nxe_)[a-f0-9]{64}\M'
     or selector_name collate "C" ~ '\msb_secret_[A-Za-z0-9_-]+\M'
     or selector_name collate "C" ~ '\meyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\M'
     or selector_name collate "C" ~ '\m([0-9]{1,3}\.){3}[0-9]{1,3}\M'
     or selector_name collate "C" ~* '\m([a-f0-9]{2}:){5}[a-f0-9]{2}\M'
     or selector_name collate "C" ~* '(?<![A-Za-z0-9_])([a-f0-9]{0,4}:){2,}[a-f0-9:.]{0,39}'
     or selector_name collate "C" ~* '\m(password|passwd|secret|token|psk|api[_-]?key|private[_-]?key|preshared[_-]?key):.'
     or selector_name collate "C" ~* '\m(set-cookie|cookie):'
  then raise exception 'invalid selected identifier' using errcode='22023';end if;
 end loop;
 sc:=monitor_v2.stream_code(p_stream);
 -- Reuse the exact owner, snapshot, range, cursor and generation checks.
 page:=monitor_v2.raw_history(p_device,p_stream,p_from,p_to,p_limit,null,p_snapshot,p_epoch,p_after_at,p_after_producer,p_after_seq,p_generation);
 if (page->>'reset_required')::boolean then return page;end if;
 -- Indexed detail lookup after the page cap, not one network read per row.
 with rows as materialized (
  select x.value meta,x.ord,
   case when o.status in (1,2) then b.items->o.detail_offset end detail
  from jsonb_array_elements(page->'rows') with ordinality x(value,ord)
  join monitor_v2.observations o on o.producer_key=(x.value->>'producer_key')::bigint and o.stream_id=sc and o.seq=(x.value->>'seq')::bigint
  left join monitor_v2.observation_blocks b on b.id=o.receipt_key
 )
 select coalesce(jsonb_agg(meta||jsonb_build_object(
   'detail_source_uptime_s',case when p_stream='process_memory' then detail->'service_resources_uptime_s' else detail->'qdisc_uptime_s' end,
   'selected',(select jsonb_agg((select case when count(*)=1 then (jsonb_agg(case when p_stream='process_memory' then
        jsonb_build_object('cpu_pct',v->'cpu_pct','core_equivalent_pct',v->'core_equivalent_pct','window_s',v->'window_s',
         'memory_bytes',v->'memory_bytes','memory_state',v->'memory_state','verified_instances',v->'verified_instances','memory_instances',v->'memory_instances')
       else jsonb_build_object('bytes',v->'bytes','bandwidth_bps',v->'bandwidth_bps','rate_mode',v->'rate_mode','capacity_estimate_bps',v->'capacity_estimate_bps',
         'max_tin_avg_delay_ms',v->'max_tin_avg_delay_ms','max_tin_peak_delay_ms',v->'max_tin_peak_delay_ms') end)->0) end
       from jsonb_array_elements(case
        when p_stream='process_memory' and jsonb_typeof(detail->'service_resources'->'rows')='array' then detail->'service_resources'->'rows'
        when p_stream='sqm' and jsonb_typeof(detail->'qdiscs')='array' then detail->'qdiscs' else '[]'::jsonb end) v
       where case when p_stream='process_memory' then v->>'name'=sel.value#>>'{}' else
        v->>'interface'=sel.value->>'interface' and v->>'handle'=sel.value->>'handle' and v->>'kind'=sel.value->>'kind' and v->>'attachment'=sel.value->>'attachment' end)
      order by sel.ord) from jsonb_array_elements(p_selectors) with ordinality sel(value,ord))
 ) order by ord),'[]'::jsonb) into projected from rows;
 return page||jsonb_build_object('selectors',p_selectors,'rows',projected);
end $$;
revoke all on function monitor_v2.selected_detail_history(uuid,text,jsonb,timestamptz,timestamptz,integer,bigint,bigint,timestamptz,bigint,bigint,bigint) from public,anon,authenticated,service_role;
grant execute on function monitor_v2.selected_detail_history(uuid,text,jsonb,timestamptz,timestamptz,integer,bigint,bigint,timestamptz,bigint,bigint,bigint) to authenticated;

create function monitor_v2.observation_detail(p_device uuid,p_producer bigint,p_stream text,p_seq bigint) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select case when o.structural_id is not null then jsonb_build_object('kind',sv.kind,'payload',sv.payload) else b.items->o.detail_offset end
 from monitor_v2.producers p join monitor_v2.observations o on o.producer_key=p.id
 left join monitor_v2.observation_blocks b on b.id=o.receipt_key and o.detail_offset is not null
 left join monitor_v2.structural_versions sv on sv.id=o.structural_id
 where p.device_id=p_device and p.id=p_producer and o.stream_id=monitor_v2.stream_code(p_stream) and o.seq=p_seq
$$;
revoke execute on function monitor_v2.observation_detail(uuid,bigint,text,bigint) from public,anon;
grant execute on function monitor_v2.observation_detail(uuid,bigint,text,bigint) to authenticated,service_role;

-- Result follows the original observation identity and ordinary RLS. An
-- expired raw result is null, never mistaken for an empty successful report.
create function monitor_v2.diagnostic_result(p_device uuid,p_id uuid) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select monitor_v2.observation_detail(p_device,r.producer_key,'diagnostics',r.result_seq)
 from monitor_v2.diagnostic_requests r where r.device_id=p_device and r.id=p_id and r.completed_at is not null
$$;
revoke execute on function monitor_v2.diagnostic_result(uuid,uuid) from public,anon;
grant execute on function monitor_v2.diagnostic_result(uuid,uuid) to authenticated,service_role;

revoke execute on function monitor_v2.bounded_number(jsonb,numeric,numeric),monitor_v2.bounded_count(jsonb),monitor_v2.safe_array(jsonb,int),monitor_v2.rich_history_gauges(int,int,jsonb) from public,anon,authenticated;
grant execute on function monitor_v2.bounded_number(jsonb,numeric,numeric),monitor_v2.bounded_count(jsonb),monitor_v2.safe_array(jsonb,int),monitor_v2.rich_history_gauges(int,int,jsonb) to service_role;
