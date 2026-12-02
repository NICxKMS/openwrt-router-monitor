-- A timestamp belongs to its CPU observation, not a previously cached object.
create or replace function private.merge_detail(p_old jsonb,p_new jsonb)
returns jsonb language sql immutable set search_path=pg_catalog as $$
  with parts as (
    select coalesce(nullif(p_old,'null'::jsonb),'{}'::jsonb) as previous,
           case when p_new ? 'cpu' then p_new else coalesce(nullif(p_new,'null'::jsonb),'{}'::jsonb)-'cpu_uptime_s' end as incoming
  ), merged as (
    select incoming,
      (case when incoming ? 'cpu' and not (incoming ? 'cpu_uptime_s')
            then previous - 'cpu_uptime_s' else previous end) || incoming as detail
    from parts
  )
  select case when octet_length(detail::text)<=65536 then detail else incoming end from merged
$$;
