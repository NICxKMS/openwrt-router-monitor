-- Exact traffic ledger: accepted byte totals independent of raw/guard expiry.
-- Load after compact-runtime.sql and before compact-ingest.sql.
-- Wall coverage is distinct from byte totals and monotonic duration sums.
-- Limit each 15-minute direction to 16 disjoint, millisecond-resolution
-- spans. If a merge would exceed that bound, keep the existing coverage
-- and mark the projection incomplete. Bytes are never shed by this cap.
create function monitor_v2.coverage_merge(p_old int4multirange,p_new int4multirange) returns int4multirange
language sql immutable strict security invoker set search_path=pg_catalog as $$
 select case when (select count(*) from unnest(p_old+p_new))<=16 then p_old+p_new else p_old end
$$;
revoke execute on function monitor_v2.coverage_merge(int4multirange,int4multirange) from public,anon,authenticated;
grant execute on function monitor_v2.coverage_merge(int4multirange,int4multirange) to service_role;

create table monitor_v2.traffic_buckets (
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 bucket timestamptz not null,
 rx_bytes numeric not null default 0 check(rx_bytes>=0),
 tx_bytes numeric not null default 0 check(tx_bytes>=0),
 rx_count integer not null default 0 check(rx_count>=0),
 tx_count integer not null default 0 check(tx_count>=0),
 rx_covered_ms bigint not null default 0 check(rx_covered_ms>=0),
 tx_covered_ms bigint not null default 0 check(tx_covered_ms>=0),
 scope text not null default 'combined' check(scope in ('combined','wan','usbwan')),
 rx_wall int4multirange not null default '{}' check(rx_wall <@ int4multirange(int4range(0,900000))),
 tx_wall int4multirange not null default '{}' check(tx_wall <@ int4multirange(int4range(0,900000))),
 rx_wall_limited boolean not null default false,
 tx_wall_limited boolean not null default false,
 primary key(device_id,scope,bucket)
);
-- Preserve intervals crossing a bucket boundary; do not invent a uniform
-- within-interval rate. One such row is normally needed per boundary at most.
create table monitor_v2.traffic_boundary (
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 boot_id uuid not null,start_ms bigint not null,
 start_at timestamptz not null,end_at timestamptz not null,duration_ms bigint not null check(duration_ms between 1 and 3600000),
 rx_bytes numeric,tx_bytes numeric,wan_rx_bytes numeric,wan_tx_bytes numeric,usbwan_rx_bytes numeric,usbwan_tx_bytes numeric,
 -- Only genuinely equal interval metadata can share a physical row.
 -- Separate partial unique indexes preserve the old per-scope identity
 -- even when another scope uses different endpoints for the same start.
 primary key(device_id,boot_id,start_ms,duration_ms,start_at,end_at),
 check(start_at<end_at),
 check(rx_bytes is not null or tx_bytes is not null or wan_rx_bytes is not null or wan_tx_bytes is not null or usbwan_rx_bytes is not null or usbwan_tx_bytes is not null),
 check(rx_bytes>=0 and tx_bytes>=0 and wan_rx_bytes>=0 and wan_tx_bytes>=0 and usbwan_rx_bytes>=0 and usbwan_tx_bytes>=0)
);
create unique index traffic_boundary_combined_identity on monitor_v2.traffic_boundary(device_id,boot_id,start_ms) where rx_bytes is not null or tx_bytes is not null;
create unique index traffic_boundary_wan_identity on monitor_v2.traffic_boundary(device_id,boot_id,start_ms) where wan_rx_bytes is not null or wan_tx_bytes is not null;
create unique index traffic_boundary_usbwan_identity on monitor_v2.traffic_boundary(device_id,boot_id,start_ms) where usbwan_rx_bytes is not null or usbwan_tx_bytes is not null;
create index traffic_boundary_time on monitor_v2.traffic_boundary(device_id,end_at);
-- No trustworthy wall time: retain exact totals but never attribute them
-- to a billing calendar period. Received day is retention/provenance only.
create table monitor_v2.traffic_unallocated (
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 received_day date not null,
 rx_bytes numeric not null default 0 check(rx_bytes>=0),
 tx_bytes numeric not null default 0 check(tx_bytes>=0),
 rx_count integer not null default 0 check(rx_count>=0),
 tx_count integer not null default 0 check(tx_count>=0),
 rx_covered_ms bigint not null default 0 check(rx_covered_ms>=0),
 tx_covered_ms bigint not null default 0 check(tx_covered_ms>=0),
 scope text not null default 'combined' check(scope in ('combined','wan','usbwan')),
 primary key(device_id,scope,received_day)
);
alter table monitor_v2.traffic_buckets enable row level security;
alter table monitor_v2.traffic_boundary enable row level security;
alter table monitor_v2.traffic_unallocated enable row level security;
revoke all on monitor_v2.traffic_buckets,monitor_v2.traffic_boundary,monitor_v2.traffic_unallocated from public,anon,authenticated,service_role;
grant select on monitor_v2.traffic_buckets,monitor_v2.traffic_boundary,monitor_v2.traffic_unallocated to authenticated;
grant select,insert,update,delete on monitor_v2.traffic_buckets,monitor_v2.traffic_unallocated to service_role;
grant select,insert,delete on monitor_v2.traffic_boundary to service_role;
grant update(rx_bytes,tx_bytes,wan_rx_bytes,wan_tx_bytes,usbwan_rx_bytes,usbwan_tx_bytes) on monitor_v2.traffic_boundary to service_role;
grant delete on monitor_v2.traffic_intervals to service_role;
create policy traffic_buckets_owner on monitor_v2.traffic_buckets for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=traffic_buckets.device_id));
create policy traffic_boundary_owner on monitor_v2.traffic_boundary for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=traffic_boundary.device_id));
create policy traffic_unallocated_owner on monitor_v2.traffic_unallocated for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=traffic_unallocated.device_id));

-- Called ONLY within the serialized ingest transaction after overlap admission.
-- Non-null p_end_at means the source confirms synchronized wall time for both
-- interval endpoints; elapsed duration itself is monotonic.
-- Store exact crossing intervals without repeating metadata for matching
-- scopes. A duplicate scope is an error, never an additive update.
-- Distinct metadata remains distinct. Partial unique indexes preserve
-- identity across rows.
create function monitor_v2.store_boundary(p_device uuid,p_boot uuid,p_start bigint,p_start_at timestamptz,p_end_at timestamptz,p_duration bigint,p_rx numeric,p_tx numeric,p_scope text) returns void
language plpgsql security invoker set search_path=pg_catalog as $$
begin
 if p_scope is null or p_scope not in ('combined','wan','usbwan') or (p_rx is null and p_tx is null) then
  raise exception 'invalid boundary scope' using errcode='22023';
 end if;
 insert into monitor_v2.traffic_boundary as t(device_id,boot_id,start_ms,start_at,end_at,duration_ms,
   rx_bytes,tx_bytes,wan_rx_bytes,wan_tx_bytes,usbwan_rx_bytes,usbwan_tx_bytes)
 values(p_device,p_boot,p_start,p_start_at,p_end_at,p_duration,
  case when p_scope='combined' then p_rx end,case when p_scope='combined' then p_tx end,
  case when p_scope='wan' then p_rx end,case when p_scope='wan' then p_tx end,
  case when p_scope='usbwan' then p_rx end,case when p_scope='usbwan' then p_tx end)
 on conflict on constraint traffic_boundary_pkey do update set
  rx_bytes=coalesce(t.rx_bytes,excluded.rx_bytes),tx_bytes=coalesce(t.tx_bytes,excluded.tx_bytes),
  wan_rx_bytes=coalesce(t.wan_rx_bytes,excluded.wan_rx_bytes),wan_tx_bytes=coalesce(t.wan_tx_bytes,excluded.wan_tx_bytes),
  usbwan_rx_bytes=coalesce(t.usbwan_rx_bytes,excluded.usbwan_rx_bytes),usbwan_tx_bytes=coalesce(t.usbwan_tx_bytes,excluded.usbwan_tx_bytes)
 where case p_scope when 'combined' then t.rx_bytes is null and t.tx_bytes is null
  when 'wan' then t.wan_rx_bytes is null and t.wan_tx_bytes is null
  when 'usbwan' then t.usbwan_rx_bytes is null and t.usbwan_tx_bytes is null else false end;
 if not found then raise exception 'duplicate boundary scope identity' using errcode='23505';end if;
end $$;
revoke execute on function monitor_v2.store_boundary(uuid,uuid,bigint,timestamptz,timestamptz,bigint,numeric,numeric,text) from public,anon,authenticated;
grant execute on function monitor_v2.store_boundary(uuid,uuid,bigint,timestamptz,timestamptz,bigint,numeric,numeric,text) to service_role;

create function monitor_v2.account_traffic(p_device uuid,p_boot uuid,p_start bigint,p_end bigint,p_rx numeric,p_tx numeric,p_start_at timestamptz,p_end_at timestamptz,p_received timestamptz,p_scope text default 'combined') returns void
language plpgsql security invoker set search_path=pg_catalog as $$
declare duration_ms bigint:=p_end-p_start; start_at timestamptz; bucket_at timestamptz; last_bucket timestamptz;
 contained boolean; lo integer; hi integer; span int4multirange;
begin
 if p_end_at is null or p_start_at is null then
  insert into monitor_v2.traffic_unallocated values(p_device,(p_received at time zone 'UTC')::date,
   coalesce(p_rx,0),coalesce(p_tx,0),(p_rx is not null)::int,(p_tx is not null)::int,
   case when p_rx is not null then duration_ms else 0 end,case when p_tx is not null then duration_ms else 0 end,p_scope)
  on conflict(device_id,scope,received_day) do update set
   rx_bytes=traffic_unallocated.rx_bytes+excluded.rx_bytes,tx_bytes=traffic_unallocated.tx_bytes+excluded.tx_bytes,
   rx_count=traffic_unallocated.rx_count+excluded.rx_count,tx_count=traffic_unallocated.tx_count+excluded.tx_count,
   rx_covered_ms=traffic_unallocated.rx_covered_ms+excluded.rx_covered_ms,tx_covered_ms=traffic_unallocated.tx_covered_ms+excluded.tx_covered_ms;
  return;
 end if;
 -- Keep even internal service calls bounded: never iterate over an
 -- invalid or unbounded wall-clock span.
 if not isfinite(p_start_at) or not isfinite(p_end_at) or p_end_at<=p_start_at
 or p_end_at-p_start_at>interval '1 hour 2 seconds' or duration_ms is null
 or duration_ms not between 1 and 3600000 then
  raise exception 'invalid coverage interval' using errcode='22023';
 end if;
 start_at:=p_start_at;
 last_bucket:=date_bin(interval '15 minutes',p_end_at-interval '1 microsecond','2000-01-01 UTC'::timestamptz);
 contained:=start_at>=last_bucket;
 if not contained then
  perform monitor_v2.store_boundary(p_device,p_boot,p_start,start_at,p_end_at,duration_ms,p_rx,p_tx,p_scope);
 end if;
 -- Split ONLY the coverage projection at quarter-hour boundaries; never
 -- proportionally split bytes. A crossing interval can create coverage-only
 -- bucket rows with zero byte counts. Contained intervals use one upsert.
 bucket_at:=date_bin(interval '15 minutes',start_at,'2000-01-01 UTC'::timestamptz);
 while bucket_at<=last_bucket loop
  lo:=ceil(extract(epoch from greatest(start_at,bucket_at)-bucket_at)*1000)::int;
  hi:=floor(extract(epoch from least(p_end_at,bucket_at+interval '15 minutes')-bucket_at)*1000)::int;
  span:=int4multirange(int4range(lo,greatest(lo,hi)));
  insert into monitor_v2.traffic_buckets(device_id,bucket,rx_bytes,tx_bytes,rx_count,tx_count,rx_covered_ms,tx_covered_ms,scope,rx_wall,tx_wall)
  values(p_device,bucket_at,
   case when contained then coalesce(p_rx,0) else 0 end,case when contained then coalesce(p_tx,0) else 0 end,
   (contained and p_rx is not null)::int,(contained and p_tx is not null)::int,
   case when contained and p_rx is not null then duration_ms else 0 end,
   case when contained and p_tx is not null then duration_ms else 0 end,p_scope,
   case when p_rx is not null then span else '{}'::int4multirange end,
   case when p_tx is not null then span else '{}'::int4multirange end)
  on conflict(device_id,scope,bucket) do update set
   rx_bytes=traffic_buckets.rx_bytes+excluded.rx_bytes,tx_bytes=traffic_buckets.tx_bytes+excluded.tx_bytes,
   rx_count=traffic_buckets.rx_count+excluded.rx_count,tx_count=traffic_buckets.tx_count+excluded.tx_count,
   rx_covered_ms=traffic_buckets.rx_covered_ms+excluded.rx_covered_ms,tx_covered_ms=traffic_buckets.tx_covered_ms+excluded.tx_covered_ms,
   rx_wall=monitor_v2.coverage_merge(traffic_buckets.rx_wall,excluded.rx_wall),
   tx_wall=monitor_v2.coverage_merge(traffic_buckets.tx_wall,excluded.tx_wall),
   rx_wall_limited=traffic_buckets.rx_wall_limited or monitor_v2.coverage_merge(traffic_buckets.rx_wall,excluded.rx_wall)<>traffic_buckets.rx_wall+excluded.rx_wall,
   tx_wall_limited=traffic_buckets.tx_wall_limited or monitor_v2.coverage_merge(traffic_buckets.tx_wall,excluded.tx_wall)<>traffic_buckets.tx_wall+excluded.tx_wall;
  bucket_at:=bucket_at+interval '15 minutes';
 end loop;
end $$;
revoke execute on function monitor_v2.account_traffic(uuid,uuid,bigint,bigint,numeric,numeric,timestamptz,timestamptz,timestamptz,text) from public,anon,authenticated;
grant execute on function monitor_v2.account_traffic(uuid,uuid,bigint,bigint,numeric,numeric,timestamptz,timestamptz,timestamptz,text) to service_role;

-- Exact lower bound from fully contained buckets/intervals. Partial
-- boundary contributions are separately reported as additional possible
-- bytes, never allocated proportionally without evidence. Null counts
-- distinguish no observations from valid zero traffic.
create function monitor_v2.traffic_summary(p_device uuid,p_from timestamptz,p_to timestamptz,p_scope text default 'combined') returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare result jsonb; coverage jsonb; elapsed_end timestamptz; elapsed_ms bigint; rx_ms bigint; tx_ms bigint; rx_limited boolean; tx_limited boolean;
begin
 if p_scope is null or p_scope not in ('combined','wan','usbwan') then raise exception 'invalid traffic scope' using errcode='22023';end if;
 if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_from>=p_to or p_to-p_from>interval '401 days' then raise exception 'invalid billing range';end if;
 if not exists(select 1 from monitor_v2.devices where id=p_device) then raise exception 'device not owned' using errcode='42501';end if;
 with candidates as (
  select rx_bytes,tx_bytes,rx_count,tx_count,rx_covered_ms,tx_covered_ms,
   bucket>=p_from and bucket+interval '15 minutes'<=p_to as complete
  from monitor_v2.traffic_buckets where device_id=p_device and scope=p_scope and bucket>=p_from-interval '15 minutes' and bucket<p_to and bucket+interval '15 minutes'>p_from
  union all
  select coalesce(rx_bytes,0),coalesce(tx_bytes,0),(rx_bytes is not null)::int,(tx_bytes is not null)::int,
   case when rx_bytes is not null then duration_ms else 0 end,
   case when tx_bytes is not null then duration_ms else 0 end,
   start_at>=p_from and end_at<=p_to
  from (
   select start_at,end_at,duration_ms,
    case p_scope when 'combined' then rx_bytes when 'wan' then wan_rx_bytes else usbwan_rx_bytes end as rx_bytes,
    case p_scope when 'combined' then tx_bytes when 'wan' then wan_tx_bytes else usbwan_tx_bytes end as tx_bytes
   from monitor_v2.traffic_boundary where device_id=p_device and end_at>p_from and start_at<p_to and end_at<=p_to+interval '1 hour 2 seconds'
  ) boundary where rx_bytes is not null or tx_bytes is not null
 )
 select jsonb_build_object(
  'rx_bytes_exact',case when sum(rx_count) filter(where complete)>0 then (sum(rx_bytes) filter(where complete))::text end,
  'tx_bytes_exact',case when sum(tx_count) filter(where complete)>0 then (sum(tx_bytes) filter(where complete))::text end,
  'rx_possible_additional',case when sum(rx_count) filter(where not complete)>0 then (sum(rx_bytes) filter(where not complete))::text end,
  'tx_possible_additional',case when sum(tx_count) filter(where not complete)>0 then (sum(tx_bytes) filter(where not complete))::text end,
  'rx_count',coalesce(sum(rx_count) filter(where complete),0),'tx_count',coalesce(sum(tx_count) filter(where complete),0),
  'rx_reported_interval_ms',coalesce(sum(rx_covered_ms) filter(where complete),0)::text,
  'tx_reported_interval_ms',coalesce(sum(tx_covered_ms) filter(where complete),0)::text,
  'unallocated_all_retained',(select jsonb_build_object(
   'rx_bytes',case when sum(rx_count)>0 then sum(rx_bytes)::text end,
   'tx_bytes',case when sum(tx_count)>0 then sum(tx_bytes)::text end,
   'rx_count',coalesce(sum(rx_count),0),'tx_count',coalesce(sum(tx_count),0),
   'rx_reported_interval_ms',coalesce(sum(rx_covered_ms),0)::text,'tx_reported_interval_ms',coalesce(sum(tx_covered_ms),0)::text)
   from monitor_v2.traffic_unallocated where device_id=p_device and scope=p_scope)) into result from candidates;
 -- Clip to elapsed wall time, not future calendar days. Missing
 -- coverage includes time before enrollment, offline/unsupported sources,
 -- retention expiry, rounding, and cap losses; it is NOT proven downtime.
 elapsed_end:=greatest(p_from,least(p_to,statement_timestamp()));
 elapsed_ms:=floor(extract(epoch from elapsed_end-p_from)*1000)::bigint;
 select coalesce(sum((select sum(upper(r)-lower(r)) from unnest(b.rx_wall*c.clip) r)),0)::bigint,
        coalesce(sum((select sum(upper(r)-lower(r)) from unnest(b.tx_wall*c.clip) r)),0)::bigint,
        coalesce(bool_or(b.rx_wall_limited),false),coalesce(bool_or(b.tx_wall_limited),false)
 into rx_ms,tx_ms,rx_limited,tx_limited
 from monitor_v2.traffic_buckets b
 cross join lateral (
  select ceil(extract(epoch from greatest(p_from,b.bucket)-b.bucket)*1000)::int lo,
         floor(extract(epoch from least(elapsed_end,b.bucket+interval '15 minutes')-b.bucket)*1000)::int hi
 ) limits
 cross join lateral (select int4multirange(int4range(limits.lo,greatest(limits.lo,limits.hi))) clip) c
 where b.device_id=p_device and b.scope=p_scope and elapsed_end>p_from
  and b.bucket>=p_from-interval '15 minutes' and b.bucket<elapsed_end and b.bucket+interval '15 minutes'>p_from;
 coverage:=jsonb_build_object('elapsed_ms',elapsed_ms::text,
  'rx_observed_wall_ms',rx_ms::text,'tx_observed_wall_ms',tx_ms::text,
  'rx_unconfirmed_ms',greatest(0,elapsed_ms-rx_ms)::text,'tx_unconfirmed_ms',greatest(0,elapsed_ms-tx_ms)::text,
  'rx_fragment_limit',rx_limited,'tx_fragment_limit',tx_limited,
  'retention_limited',p_from<statement_timestamp()-interval '400 days');
 return result||jsonb_build_object('wall_coverage',coverage);
end $$;
revoke execute on function monitor_v2.traffic_summary(uuid,timestamptz,timestamptz,text) from public,anon;
grant execute on function monitor_v2.traffic_summary(uuid,timestamptz,timestamptz,text) to authenticated,service_role;

-- Billing calendar settings are independent of the metric retention tiers.
-- Store revisions, not a mutable offset applied destructively to old totals.
create table monitor_v2.billing_policies (
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 revision bigint not null check(revision>0),
 start_day smallint not null check(start_day between 1 and 31),
 timezone text not null check(length(timezone) between 1 and 128),
 effective_at timestamptz not null,
 quota_gb integer check(quota_gb between 1 and 100000),
 primary key(device_id,revision)
);
alter table monitor_v2.billing_policies enable row level security;
revoke all on monitor_v2.billing_policies from public,anon,authenticated,service_role;
grant select on monitor_v2.billing_policies to authenticated,service_role;
grant insert on monitor_v2.billing_policies to service_role;
create policy billing_policy_owner on monitor_v2.billing_policies for select to authenticated
 using(exists(select 1 from monitor_v2.devices d where d.id=billing_policies.device_id));

-- Owner management gateway must authenticate the owner before calling this
-- service-only function. A caller-supplied owner ID is not a credential.
create function monitor_v2.set_billing_policy(p_owner uuid,p_device uuid,p_expected bigint,p_day integer,p_zone text,p_quota_gb integer default null) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare previous monitor_v2.billing_policies%rowtype; rev bigint; effective timestamptz:=statement_timestamp();
begin
 if p_day is null or p_day not between 1 and 31 or p_expected is null or p_expected<0
 or (p_quota_gb is not null and p_quota_gb not between 1 and 100000)
 or p_zone is null or length(p_zone)>128 or not exists(select 1 from pg_timezone_names where name=p_zone)
 then raise exception 'invalid billing policy' using errcode='22023';end if;
 -- Same lock as ingestion, including automatic timezone seeding.
 perform 1 from monitor_v2.credentials c join monitor_v2.devices d on d.id=c.device_id
 where d.id=p_device and d.owner_id=p_owner for update of c;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 select * into previous from monitor_v2.billing_policies where device_id=p_device order by revision desc limit 1;
 rev:=coalesce(previous.revision,0);
 if rev<>p_expected then raise exception 'billing policy revision conflict' using errcode='40001';end if;
 if previous.start_day=p_day and previous.timezone=p_zone and previous.quota_gb is not distinct from p_quota_gb then
  return jsonb_build_object('revision',rev::text,'start_day',p_day,'timezone',p_zone,'effective_at',previous.effective_at);
 end if;
 insert into monitor_v2.billing_policies values(p_device,rev+1,p_day,p_zone,effective,p_quota_gb);
 return jsonb_build_object('revision',(rev+1)::text,'start_day',p_day,'timezone',p_zone,'effective_at',effective);
end $$;
revoke execute on function monitor_v2.set_billing_policy(uuid,uuid,bigint,integer,text,integer) from public,anon,authenticated;
grant execute on function monitor_v2.set_billing_policy(uuid,uuid,bigint,integer,text,integer) to service_role;

-- Construct boundaries in local civil dates, clamping separately each
-- month. Never add a fixed 30-day interval to the previous boundary.
create function monitor_v2.billing_bounds(p_reference timestamptz,p_day integer,p_zone text) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare local_date date; m date; n date; start_date date; end_date date; prev_month date; prev_date date;
begin
 if p_reference is null or not isfinite(p_reference) or p_day is null or p_day not between 1 and 31
 or p_zone is null or length(p_zone)>128 or not exists(select 1 from pg_timezone_names where name=p_zone)
 then raise exception 'invalid billing calendar' using errcode='22023';end if;
 local_date:=(p_reference at time zone p_zone)::date;
 m:=date_trunc('month',local_date::timestamp)::date;
 start_date:=m+least(p_day,extract(day from (m+interval '1 month - 1 day'))::int)-1;
 -- Compare actual instants too: some timezones transition at midnight.
 if p_reference < (start_date::timestamp at time zone p_zone) then
  m:=(m-interval '1 month')::date;
  start_date:=m+least(p_day,extract(day from (m+interval '1 month - 1 day'))::int)-1;
 end if;
 n:=(m+interval '1 month')::date;
 end_date:=n+least(p_day,extract(day from (n+interval '1 month - 1 day'))::int)-1;
 prev_month:=(m-interval '1 month')::date;
 prev_date:=prev_month+least(p_day,extract(day from (prev_month+interval '1 month - 1 day'))::int)-1;
 return jsonb_build_object('start_date',start_date,'end_date',end_date,'previous_start_date',prev_date,
  'start_at',start_date::timestamp at time zone p_zone,'end_at',end_date::timestamp at time zone p_zone,
  'previous_start_at',prev_date::timestamp at time zone p_zone,'start_day',p_day,'timezone',p_zone);
end $$;
revoke execute on function monitor_v2.billing_bounds(timestamptz,integer,text) from public,anon;
grant execute on function monitor_v2.billing_bounds(timestamptz,integer,text) to authenticated,service_role;

-- Mode selects calendar month (day 1) or the saved ISP billing start day.
-- Both modes use the same policy timezone and authoritative ledger.
-- Reference selects the calendar cycle, not a time-travel snapshot of
-- receipts. All totals are based on accepted data currently retained.
-- Explicit older revision permits historical comparison without changing
-- original accounting or applying current settings invisibly.
create function monitor_v2.monthly_usage_summary(p_device uuid,p_mode text,p_reference timestamptz default now(),p_revision bigint default null,p_scope text default 'combined') returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare policy monitor_v2.billing_policies%rowtype; bounds jsonb; start_at timestamptz; end_at timestamptz; previous_at timestamptz;
begin
 if p_mode is null or p_mode not in ('calendar_month','billing_cycle') then raise exception 'invalid monthly usage mode' using errcode='22023';end if;
 if p_reference is null or not isfinite(p_reference) or (p_revision is not null and p_revision<0)
 then raise exception 'invalid billing reference' using errcode='22023';end if;
 if not exists(select 1 from monitor_v2.devices where id=p_device) then raise exception 'device not owned' using errcode='42501';end if;
 select * into policy from monitor_v2.billing_policies where device_id=p_device
 and (case when p_revision is null then effective_at<=p_reference else revision=p_revision end)
 order by revision desc limit 1;
 if p_revision>0 and not found then raise exception 'unknown billing revision' using errcode='22023';end if;
 bounds:=monitor_v2.billing_bounds(p_reference,case when p_mode='calendar_month' then 1 else coalesce(policy.start_day,1) end,coalesce(policy.timezone,'Asia/Kolkata'));
 start_at:=(bounds->>'start_at')::timestamptz;end_at:=(bounds->>'end_at')::timestamptz;
 previous_at:=(bounds->>'previous_start_at')::timestamptz;
 return bounds||jsonb_build_object('mode',p_mode,'scope',p_scope,'billing_start_day',coalesce(policy.start_day,1),'quota_gb',policy.quota_gb,'policy_revision',coalesce(policy.revision,0)::text,'policy_effective_at',policy.effective_at,
  'reference',p_reference,'computed_at',statement_timestamp(),
  'current',monitor_v2.traffic_summary(p_device,start_at,end_at,p_scope),
  'previous',monitor_v2.traffic_summary(p_device,previous_at,start_at,p_scope));
end $$;
revoke execute on function monitor_v2.monthly_usage_summary(uuid,text,timestamptz,bigint,text) from public,anon;
grant execute on function monitor_v2.monthly_usage_summary(uuid,text,timestamptz,bigint,text) to authenticated,service_role;
