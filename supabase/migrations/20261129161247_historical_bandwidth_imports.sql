-- Canonical, immutable day-precision imports. No legacy runtime reads or
-- synthesized quarter-hour observations. Frozen recovered amounts identify overlap.
create table public.bandwidth_history_days (
 device_id uuid not null references public.devices(id) on delete cascade,
 day date not null,
 interface_name text not null,
 role text not null check(role in ('wan','usbwan')),
 rx_bytes numeric check(rx_bytes>=0),
 tx_bytes numeric check(tx_bytes>=0),
 coverage_s double precision,
 cutover_at timestamptz not null,
 recovered_rx_bytes numeric check(recovered_rx_bytes>=0),
 recovered_tx_bytes numeric check(recovered_tx_bytes>=0),
 primary key(device_id,day,interface_name,role),
 check(day::timestamp at time zone 'UTC' < cutover_at)
);
alter table public.bandwidth_history_days enable row level security;
create policy owner_read on public.bandwidth_history_days for select to authenticated
 using(exists(select 1 from public.devices d where d.id=device_id and d.owner_id=(select auth.uid())));
revoke all on public.bandwidth_history_days from public,anon,authenticated;
grant select on public.bandwidth_history_days to authenticated;
grant all on public.bandwidth_history_days to service_role;
create trigger storage_accounting after insert or update or delete on public.bandwidth_history_days
 for each row execute function private.account_storage();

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
    and h.cutover_at<=p_as_of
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


-- Historical raw samples contain sparse collector fragments. Reconstruct the
-- last in-window snapshot using only the same boot and no future observations.
create function public.historical_snapshot(p_device_id uuid,p_from timestamptz,p_to timestamptz)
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
 select coalesce(jsonb_object_agg(k,v),'{}'::jsonb) into merged
 from (select distinct on (j.key) j.key k,j.value v
  from public.metric_samples s
  cross join lateral jsonb_each(case when jsonb_typeof(s.detail)='object' then s.detail else '{}'::jsonb end) j
  where s.device_id=p_device_id and s.boot_id=anchor.boot_id
    and s.effective_at>=greatest(p_from,anchor.effective_at-interval '2 hours')
    and s.effective_at<=anchor.effective_at and s.seq<=anchor.seq and s.uptime_s<=anchor.uptime_s
  order by j.key,s.uptime_s desc,s.seq desc,s.effective_at desc) fragments;
 return to_jsonb(anchor)||jsonb_build_object('detail',merged);
end $$;
revoke execute on function public.historical_snapshot(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.historical_snapshot(uuid,timestamptz,timestamptz) to authenticated;

create or replace function public.history(p_device_id uuid,p_from timestamptz,p_to timestamptz)
returns table(bucket timestamptz,cpu_pct double precision,cpu_min double precision,cpu_max double precision,mem_available_kb numeric,temp_c double precision,rx_bytes_delta numeric,tx_bytes_delta numeric,elapsed_s double precision,sample_count bigint,rx_delta_count bigint,tx_delta_count bigint,traffic_window_exact boolean)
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
    coalesce(s.effective_at-make_interval(secs=>s.elapsed_s)>=p_from,false)
   from public.metric_samples s where s.device_id=p_device_id and s.effective_at>=p_from and s.effective_at<p_to order by s.effective_at,s.boot_id,s.seq limit 2160;
   return;
  end if;
  rollup_from:=first_minute;
 end if;
 r:=case when p_from>=now()-interval '30 days' and p_to-p_from<=interval '2 days' then 60 when p_from>=now()-interval '180 days' and p_to-p_from<=interval '14 days' then 900 when p_from>=now()-interval '365 days' then 3600 else 86400 end;
 -- Rollups retain aggregate elapsed time, with no start bound for the deltas.
 return query select a.bucket,a.cpu_sum/nullif(a.cpu_count,0),a.cpu_min,a.cpu_max,a.mem_available_sum/nullif(a.mem_available_count,0),a.temp_sum/nullif(a.temp_count,0),a.rx_bytes,a.tx_bytes,a.coverage_s,a.sample_count,a.rx_delta_count,a.tx_delta_count,
  false
 from public.metric_rollups a where a.device_id=p_device_id and a.resolution_s=r and a.bucket>=rollup_from and a.bucket<p_to order by a.bucket;
end $$;

revoke execute on function public.history(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.history(uuid,timestamptz,timestamptz) to authenticated;
