-- Frozen imports are inspected according to physically retained observations,
-- not the time since the import. Existing production history/tail RPCs unchanged.
create function public.history_frozen(p_device_id uuid,p_from timestamptz,p_to timestamptz)
returns table(bucket timestamptz,cpu_pct double precision,cpu_min double precision,cpu_max double precision,mem_available_kb numeric,temp_c double precision,rx_bytes_delta numeric,tx_bytes_delta numeric,elapsed_s double precision,sample_count bigint,rx_delta_count bigint,tx_delta_count bigint,traffic_window_exact boolean,cpu_mean_method text)
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare r int; first_minute timestamptz; rollup_from timestamptz:=p_from; raw_incomplete bool; preferred int;begin
 if not exists(select 1 from public.devices d where d.id=p_device_id and d.owner_id=auth.uid()) then raise exception 'device not owned' using errcode='42501';end if;
 if p_from is null or p_to is null or p_to<=p_from or p_to-p_from>interval '400 days' then raise exception 'invalid history range' using errcode='22023';end if;
 -- Choose the finest suitable retained resolution without the wall-clock
 -- retention heuristic. A coarser tier that extends substantially earlier
 -- than the finer tier wins rather than silently hiding older observations.
 preferred:=case when p_to-p_from<=interval '2 days' then 60 when p_to-p_from<=interval '14 days' then 900 when p_to-p_from<=interval '90 days' then 3600 else 86400 end;
 with available as (
  select v.resolution_s, (select min(a.bucket) from public.metric_rollups a
   where a.device_id=p_device_id and a.resolution_s=v.resolution_s
    and a.bucket>=date_bin(make_interval(secs=>v.resolution_s),p_from,'2000-01-01 UTC'::timestamptz)
    and a.bucket<p_to) as first_bucket
  from (values(60),(900),(3600),(86400)) v(resolution_s) where v.resolution_s>=preferred
 ), earliest as (select min(greatest(first_bucket,p_from)) as first_bucket from available where first_bucket is not null)
 select min(a.resolution_s) into r from available a,earliest e
 where greatest(a.first_bucket,p_from)<=e.first_bucket+make_interval(secs=>a.resolution_s) and a.first_bucket is not null;
 if p_to-p_from<=interval '3 hours' and (r=60 or r is null) then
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
    coalesce(s.effective_at-make_interval(secs=>s.elapsed_s)>=p_from,false),case when s.cpu_pct is null then 'unavailable' else 'observation' end
   from public.metric_samples s where s.device_id=p_device_id and s.effective_at>=p_from and s.effective_at<p_to order by s.effective_at,s.boot_id,s.seq limit 2160;
   return;
  end if;
  rollup_from:=first_minute;
 end if;
 if r is null then return;end if;
 rollup_from:=date_bin(make_interval(secs=>r),p_from,'2000-01-01 UTC'::timestamptz);
 -- Rollups retain aggregate elapsed time, with no start bound for the deltas.
 return query select a.bucket,case when a.cpu_count>0 and a.cpu_window_count=a.cpu_count and a.cpu_window_seconds>0 then a.cpu_window_sum/a.cpu_window_seconds else a.cpu_sum/nullif(a.cpu_count,0) end,a.cpu_min,a.cpu_max,a.mem_available_sum/nullif(a.mem_available_count,0),a.temp_sum/nullif(a.temp_count,0),a.rx_bytes,a.tx_bytes,a.coverage_s,a.sample_count,a.rx_delta_count,a.tx_delta_count,
  false,case when a.cpu_count=0 then 'unavailable' when a.cpu_window_count=a.cpu_count and a.cpu_window_seconds>0 then 'window_weighted' else 'sample_mean' end
 from public.metric_rollups a where a.device_id=p_device_id and a.resolution_s=r and a.bucket>=rollup_from and a.bucket<p_to order by a.bucket;
end $$;

revoke execute on function public.history_frozen(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.history_frozen(uuid,timestamptz,timestamptz) to authenticated;


-- On-demand owner-scoped measured raw retention. Span is not continuous coverage.
create function public.raw_retention(p_device_id uuid) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare result jsonb;begin
 if not exists(select 1 from public.devices where id=p_device_id and owner_id=auth.uid()) then
  raise exception 'device not owned' using errcode='42501';end if;
 select jsonb_build_object('sample_count',count(*),'first_effective_at',min(effective_at),
  'last_effective_at',max(effective_at),'first_received_at',min(received_at),
  'last_received_at',max(received_at),'measured_at',now()) into result
 from public.metric_samples where device_id=p_device_id;
 return result;
end $$;
revoke execute on function public.raw_retention(uuid) from public,anon,authenticated;
grant execute on function public.raw_retention(uuid) to authenticated;

-- Delivery opt-in is a separate cloud setting; dashboard incidents are unaffected.
-- A server-side timestamp prevents old or previously disabled incidents from
-- becoming deliverable when the owner later enables notifications.
-- Timestamp ties are ineligible: their ordering cannot establish consent.
alter table public.devices add column notification_enabled_at timestamptz;
-- Keep notification preferences outside the strict agent configuration.
-- Only the authenticated Worker, after checking the owner, can change this.
create function public.set_notification_preference(p_device_id uuid,p_owner uuid,p_enabled boolean)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare enabled_at timestamptz;begin
 if p_enabled is null then raise exception 'invalid preference' using errcode='22023';end if;
 update public.devices set notification_enabled_at=case when p_enabled then coalesce(notification_enabled_at,now()) else null end
 where id=p_device_id and owner_id=p_owner and revoked_at is null
 returning notification_enabled_at into enabled_at;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 return jsonb_build_object('enabled',enabled_at is not null);
end $$;
revoke execute on function public.set_notification_preference(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.set_notification_preference(uuid,uuid,boolean) to service_role;
create function private.guard_notification_insert() returns trigger
language plpgsql set search_path=pg_catalog,public,private as $$
begin
 if exists(select 1 from public.devices d join public.alerts a on a.id=new.alert_id and a.device_id=d.id
  where d.id=new.device_id and d.revoked_at is null and d.notification_enabled_at is not null
   and a.opened_at>d.notification_enabled_at) then return new;end if;
 return null;
end $$;
create trigger notification_eligibility before insert on private.notification_queue
 for each row execute function private.guard_notification_insert();
revoke execute on function private.guard_notification_insert() from public,anon,authenticated;

-- Old Workers fail closed during the migration/deploy interval; never lease all owners.
create or replace function public.claim_notification_attempts(p_limit int) returns jsonb
language sql stable security definer set search_path=pg_catalog as $$ select '[]'::jsonb $$;
create function public.claim_notification_attempts(p_limit int,p_owner uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare result jsonb;begin
 with chosen as (
  select n.id from private.notification_queue n join public.devices d on d.id=n.device_id
  where d.owner_id=p_owner and d.revoked_at is null and d.notification_enabled_at is not null
    and n.created_at>d.notification_enabled_at and n.created_at>=now()-interval '24 hours'
    and n.delivered_at is null and n.attempts<8 and n.available_at<=now()
    and (n.claimed_until is null or n.claimed_until<now())
  order by n.created_at,n.id for update of n skip locked limit least(50,greatest(1,p_limit))
 ), leased as (
  update private.notification_queue n set claimed_until=now()+interval '2 minutes',attempts=attempts+1
  from chosen where n.id=chosen.id returning n.*
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',n.id,'device_id',n.device_id,'owner_id',d.owner_id,
  'alert_id',n.alert_id,'event',n.event,'message',a.message,'severity',a.severity,'created_at',n.created_at,'attempts',n.attempts)
  order by n.created_at,n.id),'[]'::jsonb) into result
 from leased n join public.devices d on d.id=n.device_id join public.alerts a on a.id=n.alert_id;
 return result;
end $$;
revoke execute on function public.claim_notification_attempts(int,uuid) from public,anon,authenticated;
grant execute on function public.claim_notification_attempts(int,uuid) to service_role;

-- Read billing cycles at a retained snapshot cutoff, even after it ages.
create or replace function public.billing_usage(p_device_id uuid,p_as_of timestamptz default now()) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare cfg jsonb;reference_at timestamptz;zone_name text;billing_day int;month_start date;cycle_start date;cycle_end date;previous_start date;
 start_at timestamptz;end_at timestamptz;prev_at timestamptz;result jsonb;
begin
 select config,least(now(),coalesce(last_seen_at,created_at,now())) into cfg,reference_at from public.devices where id=p_device_id;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 if p_as_of is null or p_as_of>now()+interval '5 minutes' or p_as_of<reference_at-interval '400 days' then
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
    and h.day::timestamp at time zone 'UTC'>=least(reference_at,p_as_of)-interval '400 days') as included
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

-- Pending rows include historical/ineligible entries until normal retention.
create or replace function public.resource_usage() returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select jsonb_build_object('database_bytes',pg_database_size(current_database()),
 'logical_budget_bytes',(select live_bytes from private.storage_budget where singleton),
 'table_bytes',(select coalesce(sum(pg_total_relation_size(c.oid)),0) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind='r'),
 'archive_bytes',(select case when count(*)=0 then 0 when count(*)=count(metadata->>'size') then sum((metadata->>'size')::numeric) else null end from storage.objects where bucket_id='router-diagnostics'),
 'archive_objects',(select count(*) from storage.objects where bucket_id='router-diagnostics'),
 'devices',(select count(*) from public.devices),'samples',(select count(*) from public.metric_samples),
 'logs',(select count(*) from public.system_logs),'notification_pending',(select count(*) from private.notification_queue where delivered_at is null),
 'notification_eligible',(select count(*) from private.notification_queue n join public.devices d on d.id=n.device_id
   where n.delivered_at is null and n.attempts<8 and d.revoked_at is null and d.notification_enabled_at is not null
    and n.created_at>d.notification_enabled_at and n.created_at>=now()-interval '24 hours'),
 'storage_deletions_pending',(select count(*) from private.storage_deletions),
 'last_maintenance_at',(select last_run_at from private.maintenance_state where singleton))
$$;
revoke execute on function public.resource_usage() from public,anon,authenticated;
grant execute on function public.resource_usage() to service_role;
