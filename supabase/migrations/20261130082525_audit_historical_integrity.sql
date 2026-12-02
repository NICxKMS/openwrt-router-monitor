-- A sparse fragment and its observation timestamp are one generation. Never
-- pair an old stamp (or member of a collector group) with a new payload.
create or replace function private.merge_detail(p_old jsonb,p_new jsonb)
returns jsonb language sql immutable set search_path=pg_catalog as $$
 with previous as (select key,value, case
  when key in ('cpu','cpu_uptime_s') then 'g:cpu'
  when key in ('wifi','wifi_uptime_s') then 'g:wifi'
  when key in ('qdiscs','qdisc_status','qdisc_uptime_s') then 'g:qdisc'
  when key in ('cake_tins','cake_tins_uptime_s') then 'g:cake'
  when key in ('memory','cpu_frequency','cpu_softirq','thermal','storage','firewall','services','service_checks','capabilities','detail_uptime_s') then 'g:detail'
  when key in ('process_accounting','process_groups','processes','processes_cpu','processes_uptime_s','process_group_omitted_count','process_group_omitted_rss_kb','process_group_omitted_pss_kb') then 'g:process'
  when key in ('service_resources','service_resources_uptime_s') then 'g:service'
  when key in ('connectivity','connectivity_uptime_s') then 'g:connectivity'
  when key in ('kernel_capabilities','kernel_capabilities_uptime_s') then 'g:capabilities'
  when key in ('sqm_config','sqm_config_status','sqm_config_uptime_s') then 'g:sqm'
  when key in ('adguard_stats','adguard_stats_uptime_s') then 'g:adguard'
  when key in ('hardware','conntrack_events','hardware_uptime_s') then 'g:hardware'
  when key in ('steering','steering_uptime_s') then 'g:steering'
  when key in ('link_errors','link_errors_uptime_s') then 'g:link'
  when key in ('routing_status','routing_status_uptime_s') then 'g:routing'
  when key in ('monitor_health','monitor_health_uptime_s') then 'g:monitor'
  when key in ('package_dependencies','package_dependency_omitted') then 'g:packages'
  else 'k:'||key end as grp from jsonb_each(coalesce(nullif(p_old,'null'::jsonb),'{}'::jsonb))),
 incoming as (select key,value, case
  when key in ('cpu','cpu_uptime_s') then 'g:cpu'
  when key in ('wifi','wifi_uptime_s') then 'g:wifi'
  when key in ('qdiscs','qdisc_status','qdisc_uptime_s') then 'g:qdisc'
  when key in ('cake_tins','cake_tins_uptime_s') then 'g:cake'
  when key in ('memory','cpu_frequency','cpu_softirq','thermal','storage','firewall','services','service_checks','capabilities','detail_uptime_s') then 'g:detail'
  when key in ('process_accounting','process_groups','processes','processes_cpu','processes_uptime_s','process_group_omitted_count','process_group_omitted_rss_kb','process_group_omitted_pss_kb') then 'g:process'
  when key in ('service_resources','service_resources_uptime_s') then 'g:service'
  when key in ('connectivity','connectivity_uptime_s') then 'g:connectivity'
  when key in ('kernel_capabilities','kernel_capabilities_uptime_s') then 'g:capabilities'
  when key in ('sqm_config','sqm_config_status','sqm_config_uptime_s') then 'g:sqm'
  when key in ('adguard_stats','adguard_stats_uptime_s') then 'g:adguard'
  when key in ('hardware','conntrack_events','hardware_uptime_s') then 'g:hardware'
  when key in ('steering','steering_uptime_s') then 'g:steering'
  when key in ('link_errors','link_errors_uptime_s') then 'g:link'
  when key in ('routing_status','routing_status_uptime_s') then 'g:routing'
  when key in ('monitor_health','monitor_health_uptime_s') then 'g:monitor'
  when key in ('package_dependencies','package_dependency_omitted') then 'g:packages'
  else 'k:'||key end as grp from jsonb_each(coalesce(nullif(p_new,'null'::jsonb),'{}'::jsonb)) where key<>'cpu_uptime_s' or coalesce(p_new ? 'cpu',false)),
 eligible as (
  select p.key,p.value,p.grp from previous p where key<>'cache_limited'
   and not exists(select 1 from incoming i where i.grp=p.grp)
 ), fresh as (
  select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) detail from incoming where key<>'cache_limited'
 ), merged as (
  select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) detail from (
   select key,value from eligible union all select key,value from incoming where key<>'cache_limited'
  ) fragments
 ), candidates as (
  select grp,jsonb_object_agg(key,value) detail,
    max(case when key like '%uptime_s' and jsonb_typeof(value)='number' then (value::text)::numeric end) stamp
  from eligible group by grp
 ), ranked as (
  select candidates.*,sum(octet_length(candidates.detail::text)) over(order by stamp desc nulls last,grp) used
  from candidates
 ), retained as (
  select ranked.detail from ranked,fresh
  where ranked.used+octet_length(fresh.detail::text)<=65500
 ), combined as (
  select key,value from fresh cross join lateral jsonb_each(fresh.detail)
  union all select key,value from retained cross join lateral jsonb_each(retained.detail)
 )
 select case when octet_length(merged.detail::text)<=65500
  then merged.detail || case when p_old->'cache_limited'='true'::jsonb then '{"cache_limited":true}'::jsonb else '{}'::jsonb end
  else (select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from combined)||'{"cache_limited":true}'::jsonb end
 from merged
$$;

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
 with fragments as (
  select j.key k,j.value v, case
  when j.key in ('cpu','cpu_uptime_s') then 'g:cpu'
  when j.key in ('wifi','wifi_uptime_s') then 'g:wifi'
  when j.key in ('qdiscs','qdisc_status','qdisc_uptime_s') then 'g:qdisc'
  when j.key in ('cake_tins','cake_tins_uptime_s') then 'g:cake'
  when j.key in ('memory','cpu_frequency','cpu_softirq','thermal','storage','firewall','services','service_checks','capabilities','detail_uptime_s') then 'g:detail'
  when j.key in ('process_accounting','process_groups','processes','processes_cpu','processes_uptime_s','process_group_omitted_count','process_group_omitted_rss_kb','process_group_omitted_pss_kb') then 'g:process'
  when j.key in ('service_resources','service_resources_uptime_s') then 'g:service'
  when j.key in ('connectivity','connectivity_uptime_s') then 'g:connectivity'
  when j.key in ('kernel_capabilities','kernel_capabilities_uptime_s') then 'g:capabilities'
  when j.key in ('sqm_config','sqm_config_status','sqm_config_uptime_s') then 'g:sqm'
  when j.key in ('adguard_stats','adguard_stats_uptime_s') then 'g:adguard'
  when j.key in ('hardware','conntrack_events','hardware_uptime_s') then 'g:hardware'
  when j.key in ('steering','steering_uptime_s') then 'g:steering'
  when j.key in ('link_errors','link_errors_uptime_s') then 'g:link'
  when j.key in ('routing_status','routing_status_uptime_s') then 'g:routing'
  when j.key in ('monitor_health','monitor_health_uptime_s') then 'g:monitor'
  when j.key in ('package_dependencies','package_dependency_omitted') then 'g:packages'
  else 'k:'||j.key end as grp,s.uptime_s,s.seq,s.effective_at
  from public.metric_samples s
  cross join lateral jsonb_each(case when jsonb_typeof(s.detail)='object' then s.detail else '{}'::jsonb end) j
  where s.device_id=p_device_id and s.boot_id=anchor.boot_id
    and (j.key<>'cpu_uptime_s' or s.detail ? 'cpu')
    and s.effective_at>=greatest(p_from,anchor.effective_at-interval '2 hours')
    and s.effective_at<=anchor.effective_at and s.seq<=anchor.seq and s.uptime_s<=anchor.uptime_s
 ), ranked as (
  select *,dense_rank() over(partition by grp order by uptime_s desc,seq desc,effective_at desc) generation from fragments
 )
 select coalesce(jsonb_object_agg(k,v),'{}'::jsonb) into merged from ranked where generation=1;
 return to_jsonb(anchor)||jsonb_build_object('detail',merged);
end $$;
revoke execute on function public.historical_snapshot(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.historical_snapshot(uuid,timestamptz,timestamptz) to authenticated;


-- New observations carry a watermark; existing aggregates remain unknown.
alter table public.bandwidth_buckets add column latest_interval_end timestamptz;
create or replace function private.accumulate_billing(p_samples public.metric_samples[]) returns void
language sql set search_path=pg_catalog,public,private as $$
 insert into public.bandwidth_buckets as a(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s,uncertain_intervals,latest_interval_end)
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
      then (hi-lo)::float8*elapsed end),count(*) filter(where uncertain),max(finish)
 from parts group by 1,2,3,4 order by 1,2,3,4
 on conflict(device_id,bucket,role,interface_name) do update set
 rx_bytes=case when a.rx_bytes is null and excluded.rx_bytes is null then null else coalesce(a.rx_bytes,0)+coalesce(excluded.rx_bytes,0) end,
 tx_bytes=case when a.tx_bytes is null and excluded.tx_bytes is null then null else coalesce(a.tx_bytes,0)+coalesce(excluded.tx_bytes,0) end,
 coverage_s=case when a.coverage_s is null and excluded.coverage_s is null then null else coalesce(a.coverage_s,0)+coalesce(excluded.coverage_s,0) end,
 uncertain_intervals=a.uncertain_intervals+excluded.uncertain_intervals,
 latest_interval_end=case when a.latest_interval_end is null then null else greatest(a.latest_interval_end,excluded.latest_interval_end) end
$$;
revoke execute on function private.accumulate_billing(public.metric_samples[]) from public,anon,authenticated;


-- A historical cutoff cannot claim traffic in a bucket that includes later observations.
create or replace function public.billing_usage(p_device_id uuid,p_as_of timestamptz default now()) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare cfg jsonb;zone_name text;billing_day int;month_start date;cycle_start date;cycle_end date;previous_start date;
 start_at timestamptz;end_at timestamptz;prev_at timestamptz;result jsonb;
begin
 select config into cfg from public.devices where id=p_device_id;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 if p_as_of is null or p_as_of>now()+interval '5 minutes' or p_as_of<now()-interval '400 days' then
  raise exception 'invalid billing date' using errcode='22023';end if;
 zone_name:=public.effective_billing_timezone(p_device_id);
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
   case when b.latest_interval_end is not null then b.latest_interval_end>p_as_of
        -- Legacy intervals may finish up to 900s after the bucket ends.
        else b.bucket+interval '30 minutes'>p_as_of and p_as_of<now() end as cutoff_omitted,
   extract(epoch from least(b.bucket+interval '15 minutes',w.hi)-greatest(b.bucket,w.lo))::numeric/900 as fraction
  from windows w join public.bandwidth_buckets b on b.device_id=p_device_id
   and b.bucket>=w.lo-interval '15 minutes' and b.bucket<w.hi
   and b.bucket+interval '15 minutes'>w.lo and b.bucket<=p_as_of
 ), imports as (
  select w.label,h.role,h.day,
   case when h.rx_bytes is not null and h.recovered_rx_bytes is not null then h.rx_bytes-h.recovered_rx_bytes end as rx_adjustment,
   case when h.tx_bytes is not null and h.recovered_tx_bytes is not null then h.tx_bytes-h.recovered_tx_bytes end as tx_adjustment,
   (h.day::timestamp at time zone 'UTC'>=w.lo
    and least((h.day+1)::timestamp at time zone 'UTC',h.cutover_at)<=w.hi
    and least((h.day+1)::timestamp at time zone 'UTC',h.cutover_at)<=p_as_of
    and h.day::timestamp at time zone 'UTC'>=now()-interval '400 days') as included
  from windows w join public.bandwidth_history_days h on h.device_id=p_device_id
   and h.day::timestamp at time zone 'UTC'<w.hi
   and least((h.day+1)::timestamp at time zone 'UTC',h.cutover_at)>w.lo
   and h.day::timestamp at time zone 'UTC'<=p_as_of
 ), ledger_totals as (
  select label,role,sum(round(rx_bytes*fraction)) filter(where not cutoff_omitted) rx_bytes,sum(round(tx_bytes*fraction)) filter(where not cutoff_omitted) tx_bytes,
   sum(coverage_s*fraction::float8) filter(where not cutoff_omitted) coverage_s,
   sum(uncertain_intervals)+count(*) filter(where fraction<>1 or cutoff_omitted) uncertain_intervals,
   count(*) filter(where cutoff_omitted) cutoff_omitted_buckets,
   min(bucket) first_bucket,max(bucket) last_bucket
  from portions group by 1,2
 ), adjustments as (
  select label,role,sum(rx_adjustment) filter(where included) rx_adjustment,
   sum(tx_adjustment) filter(where included) tx_adjustment,
   count(*) filter(where included) historical_days,
   count(*) filter(where not included or rx_adjustment is null or tx_adjustment is null) unallocated_history_days
  from imports group by 1,2
 ), totals as (
  select coalesce(l.label,a.label) label,coalesce(l.role,a.role) role,
   case when l.rx_bytes is null and a.rx_adjustment is null then null
    when coalesce(l.rx_bytes,0)+coalesce(a.rx_adjustment,0)<0 then null
    else coalesce(l.rx_bytes,0)+coalesce(a.rx_adjustment,0) end rx_bytes,
   case when l.tx_bytes is null and a.tx_adjustment is null then null
    when coalesce(l.tx_bytes,0)+coalesce(a.tx_adjustment,0)<0 then null
    else coalesce(l.tx_bytes,0)+coalesce(a.tx_adjustment,0) end tx_bytes,
   l.coverage_s,coalesce(l.uncertain_intervals,0)+coalesce(a.historical_days,0) uncertain_intervals,
   l.first_bucket,l.last_bucket,a.rx_adjustment historical_rx_adjustment,a.tx_adjustment historical_tx_adjustment,
   coalesce(l.cutoff_omitted_buckets,0) cutoff_omitted_buckets,
   coalesce(a.historical_days,0) historical_days,coalesce(a.unallocated_history_days,0) unallocated_history_days
  from ledger_totals l full join adjustments a using(label,role)
 )
 select jsonb_object_agg(w.label,coalesce((select jsonb_agg(to_jsonb(t)-'label' order by role) from totals t where t.label=w.label),'[]'::jsonb))
 into result from windows w;
 return result||jsonb_build_object('timezone',zone_name,'cycle_start',cycle_start,'cycle_end',cycle_end,'previous_start',previous_start,'as_of',p_as_of);
end $$;
revoke execute on function public.billing_usage(uuid,timestamptz) from public,anon;
grant execute on function public.billing_usage(uuid,timestamptz) to authenticated,service_role;
