-- Counts are bounded per bucket by the 12-sample/10-batch-per-minute
-- admission policy and the 400-day retention horizon. Keep sums and byte
-- counters at full precision. An out-of-domain imported count fails rather
-- than silently truncating; existing rows are checked by ALTER TYPE.
alter table public.metric_rollups
 alter column sample_count type integer,
 alter column cpu_count type integer,
 alter column mem_available_count type integer,
 alter column temp_count type integer,
 alter column rx_delta_count type integer,
 alter column tx_delta_count type integer;
-- Preserve null counts for legacy incomplete coverage and never permit
-- negative counts or a valid-observation count larger than the bucket total.
alter table public.metric_rollups add constraint metric_rollups_count_bounds check (
 sample_count>=0 and cpu_count between 0 and sample_count
 and mem_available_count between 0 and sample_count and temp_count between 0 and sample_count
 and (rx_delta_count is null or rx_delta_count between 0 and sample_count)
 and (tx_delta_count is null or tx_delta_count between 0 and sample_count)
);
-- JSONB logical-byte accounting is unchanged by narrower integer types.
create or replace function public.history(p_device_id uuid,p_from timestamptz,p_to timestamptz)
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
 return query select a.bucket,a.cpu_sum/nullif(a.cpu_count::bigint,0),a.cpu_min,a.cpu_max,a.mem_available_sum/nullif(a.mem_available_count::bigint,0),a.temp_sum/nullif(a.temp_count::bigint,0),a.rx_bytes,a.tx_bytes,a.coverage_s,a.sample_count::bigint,a.rx_delta_count::bigint,a.tx_delta_count::bigint,
  false,a.cpu_count::bigint,a.mem_available_count::bigint,a.temp_count::bigint,a.mem_available_min,a.mem_available_max,a.temp_min,a.temp_max,a.cpu_duration_s,case when a.cpu_duration_sum/nullif(a.cpu_duration_s,0) between 100 and 100.000000001 then 100::double precision else a.cpu_duration_sum/nullif(a.cpu_duration_s,0) end
 from public.metric_rollups a where a.device_id=p_device_id and a.resolution_s=r and a.bucket>=rollup_from and a.bucket<p_to order by a.bucket;
end $$;

revoke execute on function public.history(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.history(uuid,timestamptz,timestamptz) to authenticated;

create or replace function public.history_tail(p_device_id uuid,p_from timestamptz,p_to timestamptz,p_tail_from timestamptz)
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
 return query select a.bucket,a.cpu_sum/nullif(a.cpu_count::bigint,0),a.cpu_min,a.cpu_max,a.mem_available_sum/nullif(a.mem_available_count::bigint,0),a.temp_sum/nullif(a.temp_count::bigint,0),a.rx_bytes,a.tx_bytes,a.coverage_s,a.sample_count::bigint,a.rx_delta_count::bigint,a.tx_delta_count::bigint,false,a.cpu_count::bigint,a.mem_available_count::bigint,a.temp_count::bigint,a.mem_available_min,a.mem_available_max,a.temp_min,a.temp_max,a.cpu_duration_s,case when a.cpu_duration_sum/nullif(a.cpu_duration_s,0) between 100 and 100.000000001 then 100::double precision else a.cpu_duration_sum/nullif(a.cpu_duration_s,0) end
 from public.metric_rollups a where a.device_id=p_device_id and a.resolution_s=r and a.bucket>=start_at and a.bucket<p_to order by a.bucket;
end $$;
revoke execute on function public.history_tail(uuid,timestamptz,timestamptz,timestamptz) from public,anon;
grant execute on function public.history_tail(uuid,timestamptz,timestamptz,timestamptz) to authenticated;
