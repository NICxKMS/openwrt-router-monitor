-- Two nullable additive values per existing bucket. A bucket containing
-- any untimed valid CPU observation has unknown duration statistics.
-- Ingestion acquires the storage budget before rollup writes; retention
-- can also hold rollup locks before accounting. Never wait while holding
-- the other relation's lock: retry this atomic migration in a quiet window.
lock table private.storage_budget in share row exclusive mode nowait;
lock table public.metric_rollups in access exclusive mode nowait;
alter table public.metric_rollups add column cpu_duration_s double precision,
 add column cpu_duration_sum double precision;
-- Existing rows gain null JSON keys in the logical budget estimator.
update private.storage_budget set live_bytes=live_bytes+(
 select coalesce(sum(octet_length(to_jsonb(a)::text)-octet_length((to_jsonb(a)-'cpu_duration_s'-'cpu_duration_sum')::text)),0)
 from public.metric_rollups a) where singleton;

create or replace function private.accumulate_batch(p_samples public.metric_samples[]) returns void language plpgsql set search_path=pg_catalog,public,private as $$
begin
 if cardinality(p_samples)=0 then return;end if;
 insert into public.metric_rollups as a(
  device_id,resolution_s,bucket,sample_count,cpu_min,cpu_max,cpu_sum,cpu_count,cpu_duration_s,cpu_duration_sum,
  mem_available_min,mem_available_max,mem_available_sum,mem_available_count,
  temp_min,temp_max,temp_sum,temp_count,rx_bytes,tx_bytes,coverage_s,rx_delta_count,tx_delta_count
 )
 with timed as materialized (select s.*, case when s.cpu_pct is not null and jsonb_typeof(s.detail#>'{cpu,window_s}')='number' and jsonb_typeof(s.detail->'cpu_uptime_s')='number'
     then case when (s.detail#>>'{cpu,window_s}')::numeric between 0.001 and 3600
       and (s.detail->>'cpu_uptime_s')::numeric between (s.detail#>>'{cpu,window_s}')::numeric and s.uptime_s
      then (s.detail#>>'{cpu,window_s}')::double precision end end as cpu_window_s from unnest(p_samples) s)
 select s.device_id,r,to_timestamp(floor(extract(epoch from s.effective_at)/r)*r),count(*),
 min(s.cpu_pct),max(s.cpu_pct),sum(s.cpu_pct),count(s.cpu_pct),
 case when count(s.cpu_pct)=count(s.cpu_window_s) then sum(s.cpu_window_s) end,
 case when count(s.cpu_pct)=count(s.cpu_window_s) then sum(s.cpu_pct*s.cpu_window_s) end,
 min(s.mem_available_kb),max(s.mem_available_kb),sum(s.mem_available_kb),count(s.mem_available_kb),
 min(s.temp_c),max(s.temp_c),sum(s.temp_c),count(s.temp_c),
 sum(s.rx_bytes_delta),sum(s.tx_bytes_delta),
 sum(case when s.rx_bytes_delta is not null or s.tx_bytes_delta is not null then s.elapsed_s end),
 count(s.rx_bytes_delta),count(s.tx_bytes_delta)
 from timed s cross join unnest(array[60,900,3600,86400]) resolutions(r)
 group by 1,2,3
 order by 1,2,3
 on conflict(device_id,resolution_s,bucket) do update set
 sample_count=a.sample_count+excluded.sample_count,
 rx_delta_count=a.rx_delta_count+excluded.rx_delta_count,tx_delta_count=a.tx_delta_count+excluded.tx_delta_count,
 cpu_min=least(a.cpu_min,excluded.cpu_min),cpu_max=greatest(a.cpu_max,excluded.cpu_max),
 cpu_sum=case when a.cpu_sum is null and excluded.cpu_sum is null then null else coalesce(a.cpu_sum,0)+coalesce(excluded.cpu_sum,0) end,cpu_count=a.cpu_count+excluded.cpu_count,
 cpu_duration_s=case when (a.cpu_count>0 and a.cpu_duration_s is null) or (excluded.cpu_count>0 and excluded.cpu_duration_s is null) then null else coalesce(a.cpu_duration_s,excluded.cpu_duration_s)+case when a.cpu_duration_s is not null and excluded.cpu_duration_s is not null then excluded.cpu_duration_s else 0 end end,
 cpu_duration_sum=case when (a.cpu_count>0 and a.cpu_duration_s is null) or (excluded.cpu_count>0 and excluded.cpu_duration_s is null) then null else coalesce(a.cpu_duration_sum,excluded.cpu_duration_sum)+case when a.cpu_duration_sum is not null and excluded.cpu_duration_sum is not null then excluded.cpu_duration_sum else 0 end end,
 mem_available_min=least(a.mem_available_min,excluded.mem_available_min),mem_available_max=greatest(a.mem_available_max,excluded.mem_available_max),
 mem_available_sum=case when a.mem_available_sum is null and excluded.mem_available_sum is null then null else coalesce(a.mem_available_sum,0)+coalesce(excluded.mem_available_sum,0) end,mem_available_count=a.mem_available_count+excluded.mem_available_count,
 temp_min=least(a.temp_min,excluded.temp_min),temp_max=greatest(a.temp_max,excluded.temp_max),
 temp_sum=case when a.temp_sum is null and excluded.temp_sum is null then null else coalesce(a.temp_sum,0)+coalesce(excluded.temp_sum,0) end,temp_count=a.temp_count+excluded.temp_count,
 rx_bytes=case when a.rx_bytes is null and excluded.rx_bytes is null then null else coalesce(a.rx_bytes,0)+coalesce(excluded.rx_bytes,0) end,
 tx_bytes=case when a.tx_bytes is null and excluded.tx_bytes is null then null else coalesce(a.tx_bytes,0)+coalesce(excluded.tx_bytes,0) end,
 coverage_s=case when a.coverage_s is null and excluded.coverage_s is null then null else coalesce(a.coverage_s,0)+coalesce(excluded.coverage_s,0) end;

 perform private.accumulate_billing(p_samples);
end $$;

drop function public.history(uuid,timestamptz,timestamptz);
drop function public.history_tail(uuid,timestamptz,timestamptz,timestamptz);
create function public.history(p_device_id uuid,p_from timestamptz,p_to timestamptz)
returns table(bucket timestamptz,cpu_pct double precision,cpu_min double precision,cpu_max double precision,mem_available_kb numeric,temp_c double precision,rx_bytes_delta numeric,tx_bytes_delta numeric,elapsed_s double precision,sample_count bigint,rx_delta_count bigint,tx_delta_count bigint,traffic_window_exact boolean,cpu_count bigint,mem_available_count bigint,temp_count bigint,mem_available_min bigint,mem_available_max bigint,temp_min double precision,temp_max double precision,cpu_window_s double precision,cpu_interval_avg double precision)
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare r int; first_minute timestamptz; rollup_from timestamptz:=p_from; raw_incomplete bool;begin
 if not exists(select 1 from public.devices d where d.id=p_device_id and d.owner_id=auth.uid()) then raise exception 'device not owned' using errcode='42501';end if;
 if p_from is null or p_to is null or p_to<=p_from or p_to-p_from>interval '400 days' then raise exception 'invalid history range' using errcode='22023';end if;
 if p_to-p_from<=interval '3 hours' and p_from>=now()-make_interval(days=>(select least(7,greatest(1,coalesce((config->>'retention_raw_days')::int,3))) from public.devices where id=p_device_id)) then
  first_minute:=date_trunc('minute',p_from);
  -- Compare complete bucket counts, including the edges of the requested range.
  -- This also detects retained raw rows interleaved with older rows removed by the cap.
  select exists(
   select 1 from public.metric_rollups a
   left join (
    select date_trunc('minute',s.effective_at) as minute,count(*) as sample_count
    from public.metric_samples s
    where s.device_id=p_device_id and s.effective_at>=first_minute
      and s.effective_at<date_trunc('minute',p_to)+interval '1 minute'
    group by 1
   ) raw on raw.minute=a.bucket
   where a.device_id=p_device_id and a.resolution_s=60 and a.bucket>=first_minute and a.bucket<p_to
     and coalesce(raw.sample_count,0)<a.sample_count
  ) into raw_incomplete;
  if not raw_incomplete and not exists(
   select 1 from public.metric_samples s
   where s.device_id=p_device_id and s.effective_at>=p_from and s.effective_at<p_to
   offset 2160
  ) then
   return query select s.effective_at,s.cpu_pct,s.cpu_pct,s.cpu_pct,s.mem_available_kb::numeric,s.temp_c,s.rx_bytes_delta::numeric,s.tx_bytes_delta::numeric,s.elapsed_s,1::bigint,(s.rx_bytes_delta is not null)::int::bigint,(s.tx_bytes_delta is not null)::int::bigint,
    coalesce(s.effective_at-make_interval(secs=>s.elapsed_s)>=p_from,false),(s.cpu_pct is not null)::int::bigint,(s.mem_available_kb is not null)::int::bigint,(s.temp_c is not null)::int::bigint,s.mem_available_kb,s.mem_available_kb,s.temp_c,s.temp_c,
    case when s.cpu_pct is not null and jsonb_typeof(s.detail#>'{cpu,window_s}')='number' and jsonb_typeof(s.detail->'cpu_uptime_s')='number'
     then case when (s.detail#>>'{cpu,window_s}')::numeric between 0.001 and 3600
       and (s.detail->>'cpu_uptime_s')::numeric between (s.detail#>>'{cpu,window_s}')::numeric and s.uptime_s
      then (s.detail#>>'{cpu,window_s}')::double precision end end,s.cpu_pct
   from public.metric_samples s where s.device_id=p_device_id and s.effective_at>=p_from and s.effective_at<p_to order by s.effective_at,s.boot_id,s.seq limit 2160;
   return;
  end if;
  rollup_from:=first_minute;
 end if;
 r:=case when p_from>=now()-interval '30 days' and p_to-p_from<=interval '2 days' then 60 when p_from>=now()-interval '180 days' and p_to-p_from<=interval '14 days' then 900 when p_from>=now()-interval '365 days' then 3600 else 86400 end;
 -- Rollups retain aggregate elapsed time, with no start bound for the deltas.
 return query select a.bucket,a.cpu_sum/nullif(a.cpu_count,0),a.cpu_min,a.cpu_max,a.mem_available_sum/nullif(a.mem_available_count,0),a.temp_sum/nullif(a.temp_count,0),a.rx_bytes,a.tx_bytes,a.coverage_s,a.sample_count,a.rx_delta_count,a.tx_delta_count,
  false,a.cpu_count,a.mem_available_count,a.temp_count,a.mem_available_min,a.mem_available_max,a.temp_min,a.temp_max,a.cpu_duration_s,case when a.cpu_duration_sum/nullif(a.cpu_duration_s,0) between 100 and 100.000000001 then 100::double precision else a.cpu_duration_sum/nullif(a.cpu_duration_s,0) end
 from public.metric_rollups a where a.device_id=p_device_id and a.resolution_s=r and a.bucket>=rollup_from and a.bucket<p_to order by a.bucket;
end $$;

revoke execute on function public.history(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.history(uuid,timestamptz,timestamptz) to authenticated;

create function public.history_tail(p_device_id uuid,p_from timestamptz,p_to timestamptz,p_tail_from timestamptz)
returns table(bucket timestamptz,cpu_pct double precision,cpu_min double precision,cpu_max double precision,mem_available_kb numeric,temp_c double precision,rx_bytes_delta numeric,tx_bytes_delta numeric,elapsed_s double precision,sample_count bigint,rx_delta_count bigint,tx_delta_count bigint,traffic_window_exact boolean,cpu_count bigint,mem_available_count bigint,temp_count bigint,mem_available_min bigint,mem_available_max bigint,temp_min double precision,temp_max double precision,cpu_window_s double precision,cpu_interval_avg double precision)
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare r int;start_at timestamptz;
begin
 if not exists(select 1 from public.devices d where d.id=p_device_id and d.owner_id=auth.uid()) then raise exception 'device not owned' using errcode='42501';end if;
 if p_from is null or p_to is null or p_tail_from is null or p_to-p_from<=interval '3 hours'
  or p_to-p_from>interval '400 days' or p_tail_from<p_from or p_tail_from>=p_to then
  raise exception 'invalid tail range' using errcode='22023';end if;
 r:=case when p_from>=now()-interval '30 days' and p_to-p_from<=interval '2 days' then 60 when p_from>=now()-interval '180 days' and p_to-p_from<=interval '14 days' then 900 when p_from>=now()-interval '365 days' then 3600 else 86400 end;
 start_at:=greatest(p_from,date_bin(make_interval(secs=>r),p_tail_from,'2000-01-01 UTC'::timestamptz));
 return query select a.bucket,a.cpu_sum/nullif(a.cpu_count,0),a.cpu_min,a.cpu_max,a.mem_available_sum/nullif(a.mem_available_count,0),a.temp_sum/nullif(a.temp_count,0),a.rx_bytes,a.tx_bytes,a.coverage_s,a.sample_count,a.rx_delta_count,a.tx_delta_count,false,a.cpu_count,a.mem_available_count,a.temp_count,a.mem_available_min,a.mem_available_max,a.temp_min,a.temp_max,a.cpu_duration_s,case when a.cpu_duration_sum/nullif(a.cpu_duration_s,0) between 100 and 100.000000001 then 100::double precision else a.cpu_duration_sum/nullif(a.cpu_duration_s,0) end
 from public.metric_rollups a where a.device_id=p_device_id and a.resolution_s=r and a.bucket>=start_at and a.bucket<p_to order by a.bucket;
end $$;
revoke execute on function public.history_tail(uuid,timestamptz,timestamptz,timestamptz) from public,anon;
grant execute on function public.history_tail(uuid,timestamptz,timestamptz,timestamptz) to authenticated;
