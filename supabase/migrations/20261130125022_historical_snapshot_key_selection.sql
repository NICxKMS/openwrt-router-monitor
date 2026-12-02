-- Rank only keys and source identities; fetch payloads for winning observations.
create or replace function public.historical_snapshot(p_device_id uuid,p_from timestamptz,p_to timestamptz)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare anchor public.metric_samples;merged jsonb;
begin
 if not exists(select 1 from public.devices d where d.id=p_device_id and d.owner_id=auth.uid())
 then raise exception 'device not owned' using errcode='42501';end if;
 if p_from is null or p_to is null or p_to<=p_from or p_to-p_from>interval '400 days'
 then raise exception 'invalid history range' using errcode='22023';end if;
 select * into anchor from public.metric_samples s where s.device_id=p_device_id
  and s.effective_at>=p_from and s.effective_at<p_to
 order by s.effective_at desc,s.seq desc,s.boot_id desc limit 1;
 if not found then return null;end if;
 with winners as materialized (
 select distinct on (j.key) j.key,s.seq
 from public.metric_samples s
 cross join lateral jsonb_object_keys(case when jsonb_typeof(s.detail)='object' then s.detail else '{}'::jsonb end) j(key)
 where s.device_id=p_device_id and s.boot_id=anchor.boot_id
 and s.effective_at>=greatest(p_from,anchor.effective_at-interval '2 hours')
 and s.effective_at<=anchor.effective_at and s.seq<=anchor.seq and s.uptime_s<=anchor.uptime_s
 order by j.key,s.uptime_s desc,s.seq desc,s.effective_at desc)
 select coalesce(jsonb_object_agg(w.key,case when w.key='meminfo' and s.detail->w.key='{"_from_sample_columns":true}'::jsonb and s.mem_total_kb is not null and s.mem_available_kb is not null and s.mem_free_kb is not null and s.cached_kb is not null and s.slab_kb is not null and s.sreclaimable_kb is not null and s.sunreclaim_kb is not null then jsonb_build_object('mem_total_kb',s.mem_total_kb,'mem_available_kb',s.mem_available_kb,'mem_free_kb',s.mem_free_kb,'cached_kb',s.cached_kb,'slab_kb',s.slab_kb,'sreclaimable_kb',s.sreclaimable_kb,'sunreclaim_kb',s.sunreclaim_kb) else s.detail->w.key end),'{}'::jsonb) into merged
 from winners w join public.metric_samples s on s.device_id=p_device_id and s.boot_id=anchor.boot_id and s.seq=w.seq;
 return to_jsonb(anchor)||jsonb_build_object('detail',merged);
end $$;
revoke execute on function public.historical_snapshot(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.historical_snapshot(uuid,timestamptz,timestamptz) to authenticated;
