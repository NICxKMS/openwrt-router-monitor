-- Include complete imported source days in historical as-of queries.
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
  select label,role,sum(round(rx_bytes*fraction)) rx_bytes,sum(round(tx_bytes*fraction)) tx_bytes,
   sum(coverage_s*fraction::float8) coverage_s,sum(uncertain_intervals)+count(*) filter(where fraction<>1) uncertain_intervals,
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
   coalesce(a.historical_days,0) historical_days,coalesce(a.unallocated_history_days,0) unallocated_history_days
  from ledger_totals l full join adjustments a using(label,role)
 )
 select jsonb_object_agg(w.label,coalesce((select jsonb_agg(to_jsonb(t)-'label' order by role) from totals t where t.label=w.label),'[]'::jsonb))
 into result from windows w;
 return result||jsonb_build_object('timezone',zone_name,'cycle_start',cycle_start,'cycle_end',cycle_end,'previous_start',previous_start,'as_of',p_as_of);
end $$;
revoke execute on function public.billing_usage(uuid,timestamptz) from public,anon;
grant execute on function public.billing_usage(uuid,timestamptz) to authenticated,service_role;
