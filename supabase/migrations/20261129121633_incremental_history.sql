-- Incremental live-window rollups retain the resolution of the whole window.
-- Raw/short windows continue to use history() and its completeness checks.
create function public.history_tail(p_device_id uuid,p_from timestamptz,p_to timestamptz,p_tail_from timestamptz)
returns table(bucket timestamptz,cpu_pct double precision,cpu_min double precision,cpu_max double precision,mem_available_kb numeric,temp_c double precision,rx_bytes_delta numeric,tx_bytes_delta numeric,elapsed_s double precision,sample_count bigint,rx_delta_count bigint,tx_delta_count bigint,traffic_window_exact boolean)
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare r int;start_at timestamptz;
begin
 if not exists(select 1 from public.devices d where d.id=p_device_id and d.owner_id=auth.uid()) then raise exception 'device not owned' using errcode='42501';end if;
 if p_from is null or p_to is null or p_tail_from is null or p_to-p_from<=interval '3 hours'
  or p_to-p_from>interval '400 days' or p_tail_from<p_from or p_tail_from>=p_to then
  raise exception 'invalid tail range' using errcode='22023';end if;
 r:=case when p_from>=now()-interval '30 days' and p_to-p_from<=interval '2 days' then 60 when p_from>=now()-interval '180 days' and p_to-p_from<=interval '14 days' then 900 when p_from>=now()-interval '365 days' then 3600 else 86400 end;
 start_at:=greatest(p_from,date_bin(make_interval(secs=>r),p_tail_from,'2000-01-01 UTC'::timestamptz));
 return query select a.bucket,a.cpu_sum/nullif(a.cpu_count,0),a.cpu_min,a.cpu_max,a.mem_available_sum/nullif(a.mem_available_count,0),a.temp_sum/nullif(a.temp_count,0),a.rx_bytes,a.tx_bytes,a.coverage_s,a.sample_count,a.rx_delta_count,a.tx_delta_count,false
 from public.metric_rollups a where a.device_id=p_device_id and a.resolution_s=r and a.bucket>=start_at and a.bucket<p_to order by a.bucket;
end $$;
revoke execute on function public.history_tail(uuid,timestamptz,timestamptz,timestamptz) from public,anon;
grant execute on function public.history_tail(uuid,timestamptz,timestamptz,timestamptz) to authenticated;
