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

-- The three fixed scopes have identical bucket expiry but independent
-- counters, directional coverage and presence. A nullable typed slot avoids
-- repeated UUID/time keys and indexes without treating absent as zero.
create type monitor_v2.bucket_value as (
 rx_bytes numeric,tx_bytes numeric,rx_count integer,tx_count integer,
 rx_covered_ms bigint,tx_covered_ms bigint,rx_wall int4multirange,tx_wall int4multirange,
 rx_wall_limited boolean,tx_wall_limited boolean
);
revoke usage on type monitor_v2.bucket_value from public,anon;
grant usage on type monitor_v2.bucket_value to authenticated,service_role;
create function monitor_v2.bucket_value_valid(p monitor_v2.bucket_value) returns boolean
language sql immutable security invoker set search_path=pg_catalog as $$
 select p is not distinct from null::monitor_v2.bucket_value or
 (p is not null and (p).rx_bytes>=0 and (p).tx_bytes>=0 and (p).rx_count>=0 and (p).tx_count>=0
  and (p).rx_covered_ms>=0 and (p).tx_covered_ms>=0
  and (p).rx_wall <@ int4multirange(int4range(0,900000))
  and (p).tx_wall <@ int4multirange(int4range(0,900000))
  and (select count(*) from unnest((p).rx_wall))<=16
  and (select count(*) from unnest((p).tx_wall))<=16)
$$;
revoke execute on function monitor_v2.bucket_value_valid(monitor_v2.bucket_value) from public,anon,authenticated;
grant execute on function monitor_v2.bucket_value_valid(monitor_v2.bucket_value) to service_role;
-- Immutable owner-scoped identities. Short surrogate keys are never
-- reused for another accounting identity, even when topology changes.
create table monitor_v2.traffic_scope_catalog(
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 scope text not null check(scope~'^uplink:[0-9a-f]{32}$'),
 scope_key bigint generated always as identity,
 first_received_at timestamptz not null,
 primary key(device_id,scope),unique(scope_key)
);
alter table monitor_v2.traffic_scope_catalog enable row level security;
revoke all on monitor_v2.traffic_scope_catalog from public,anon,authenticated,service_role;
grant select on monitor_v2.traffic_scope_catalog to authenticated,service_role;
grant insert on monitor_v2.traffic_scope_catalog to service_role;
create policy traffic_scope_owner on monitor_v2.traffic_scope_catalog for select to authenticated
 using(exists(select 1 from monitor_v2.devices d where d.id=traffic_scope_catalog.device_id));

-- Store only present identities, not a dense array indexed by lifetime
-- registration number. Historical identities cannot make empty slots grow.
-- Flat encoding removes the nested tuple header. Null TX metadata means
-- exactly equal to RX metadata (not unknown); the decoded bucket is complete.
-- Bytes remain independent numerics, including arbitrarily large totals.
create type monitor_v2.scoped_bucket_value as (
 scope_key bigint,rx_covered_ms bigint,tx_covered_ms bigint,rx_count integer,tx_count integer,
 rx_bytes numeric,tx_bytes numeric,rx_wall int4multirange,tx_wall int4multirange,
 rx_wall_limited boolean,tx_wall_limited boolean
);
create type monitor_v2.scoped_boundary_value as (scope_key bigint, rx_bytes numeric, tx_bytes numeric);
revoke usage on type monitor_v2.scoped_bucket_value,monitor_v2.scoped_boundary_value from public,anon;
grant usage on type monitor_v2.scoped_bucket_value,monitor_v2.scoped_boundary_value to authenticated,service_role;
create function monitor_v2.pack_scoped_bucket(p_key bigint,p monitor_v2.bucket_value)
returns monitor_v2.scoped_bucket_value language sql immutable strict security invoker set search_path=pg_catalog as $$
 select row(p_key,(p).rx_covered_ms,nullif((p).tx_covered_ms,(p).rx_covered_ms),
  (p).rx_count,nullif((p).tx_count,(p).rx_count),(p).rx_bytes,(p).tx_bytes,
  (p).rx_wall,nullif((p).tx_wall,(p).rx_wall),(p).rx_wall_limited,
  nullif((p).tx_wall_limited,(p).rx_wall_limited))::monitor_v2.scoped_bucket_value
$$;
create function monitor_v2.unpack_scoped_bucket(p monitor_v2.scoped_bucket_value)
returns monitor_v2.bucket_value language sql immutable strict security invoker set search_path=pg_catalog as $$
 select row((p).rx_bytes,(p).tx_bytes,(p).rx_count,coalesce((p).tx_count,(p).rx_count),
  (p).rx_covered_ms,coalesce((p).tx_covered_ms,(p).rx_covered_ms),
  (p).rx_wall,coalesce((p).tx_wall,(p).rx_wall),(p).rx_wall_limited,
  coalesce((p).tx_wall_limited,(p).rx_wall_limited))::monitor_v2.bucket_value
$$;
revoke execute on function monitor_v2.pack_scoped_bucket(bigint,monitor_v2.bucket_value),monitor_v2.unpack_scoped_bucket(monitor_v2.scoped_bucket_value) from public,anon,authenticated;
grant execute on function monitor_v2.pack_scoped_bucket(bigint,monitor_v2.bucket_value),monitor_v2.unpack_scoped_bucket(monitor_v2.scoped_bucket_value) to service_role;
create function monitor_v2.scoped_bucket_valid(p monitor_v2.scoped_bucket_value[]) returns boolean
language sql immutable security invoker set search_path=pg_catalog as $$
 select p is null or (cardinality(p)>0 and
  (select count(*)=count(distinct scope_key) and bool_and(coalesce(scope_key>0 and monitor_v2.unpack_scoped_bucket(v) is not null and monitor_v2.bucket_value_valid(monitor_v2.unpack_scoped_bucket(v)),false))
   from unnest(p) v))
$$;
create function monitor_v2.scoped_boundary_valid(p monitor_v2.scoped_boundary_value[]) returns boolean
language sql immutable security invoker set search_path=pg_catalog as $$
 select p is null or (cardinality(p)>0 and
  (select count(*)=count(distinct scope_key) and bool_and(scope_key>0 and
   (rx_bytes is not null or tx_bytes is not null) and coalesce(rx_bytes>=0 and rx_bytes=trunc(rx_bytes),true)
   and coalesce(tx_bytes>=0 and tx_bytes=trunc(tx_bytes),true))
   from unnest(p) v))
$$;
revoke execute on function monitor_v2.scoped_bucket_valid(monitor_v2.scoped_bucket_value[]),monitor_v2.scoped_boundary_valid(monitor_v2.scoped_boundary_value[]) from public,anon,authenticated;
grant execute on function monitor_v2.scoped_bucket_valid(monitor_v2.scoped_bucket_value[]),monitor_v2.scoped_boundary_valid(monitor_v2.scoped_boundary_value[]) to service_role;
create table monitor_v2.traffic_bucket_sets (
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 bucket timestamptz not null,
 combined monitor_v2.bucket_value,wan monitor_v2.bucket_value,usbwan monitor_v2.bucket_value,
 dynamic_scopes monitor_v2.scoped_bucket_value[],
 primary key(device_id,bucket),
 check(combined is not null or wan is not null or usbwan is not null or dynamic_scopes is not null),
 check(monitor_v2.scoped_bucket_valid(dynamic_scopes)),
 check(monitor_v2.bucket_value_valid(combined) and monitor_v2.bucket_value_valid(wan) and monitor_v2.bucket_value_valid(usbwan))
);
alter table monitor_v2.traffic_bucket_sets enable row level security;
revoke all on monitor_v2.traffic_bucket_sets from public,anon,authenticated,service_role;
grant select on monitor_v2.traffic_bucket_sets to authenticated;
grant select,insert,update,delete on monitor_v2.traffic_bucket_sets to service_role;
create policy traffic_buckets_owner on monitor_v2.traffic_bucket_sets for select to authenticated
 using(exists(select 1 from monitor_v2.devices d where d.id=traffic_bucket_sets.device_id));
-- Preserve the logical scoped read contract under the underlying owner RLS.
-- Literal scope branches allow the planner to eliminate unused projections.
create view monitor_v2.traffic_buckets with (security_invoker=true) as
 select device_id,bucket,(combined).rx_bytes as rx_bytes,(combined).tx_bytes as tx_bytes,
 (combined).rx_count as rx_count,(combined).tx_count as tx_count,
 (combined).rx_covered_ms as rx_covered_ms,(combined).tx_covered_ms as tx_covered_ms,
 'combined'::text as scope,(combined).rx_wall as rx_wall,(combined).tx_wall as tx_wall,
 (combined).rx_wall_limited as rx_wall_limited,(combined).tx_wall_limited as tx_wall_limited
 from monitor_v2.traffic_bucket_sets where combined is not null
union all
 select device_id,bucket,(wan).rx_bytes as rx_bytes,(wan).tx_bytes as tx_bytes,
 (wan).rx_count as rx_count,(wan).tx_count as tx_count,
 (wan).rx_covered_ms as rx_covered_ms,(wan).tx_covered_ms as tx_covered_ms,
 'wan'::text as scope,(wan).rx_wall as rx_wall,(wan).tx_wall as tx_wall,
 (wan).rx_wall_limited as rx_wall_limited,(wan).tx_wall_limited as tx_wall_limited
 from monitor_v2.traffic_bucket_sets where wan is not null
union all
 select device_id,bucket,(usbwan).rx_bytes as rx_bytes,(usbwan).tx_bytes as tx_bytes,
 (usbwan).rx_count as rx_count,(usbwan).tx_count as tx_count,
 (usbwan).rx_covered_ms as rx_covered_ms,(usbwan).tx_covered_ms as tx_covered_ms,
 'usbwan'::text as scope,(usbwan).rx_wall as rx_wall,(usbwan).tx_wall as tx_wall,
 (usbwan).rx_wall_limited as rx_wall_limited,(usbwan).tx_wall_limited as tx_wall_limited
 from monitor_v2.traffic_bucket_sets where usbwan is not null
union all
 select b.device_id,b.bucket,v.rx_bytes,v.tx_bytes,
 v.rx_count,coalesce(v.tx_count,v.rx_count),v.rx_covered_ms,coalesce(v.tx_covered_ms,v.rx_covered_ms),
 c.scope,v.rx_wall,coalesce(v.tx_wall,v.rx_wall),v.rx_wall_limited,coalesce(v.tx_wall_limited,v.rx_wall_limited)
 from monitor_v2.traffic_bucket_sets b
 cross join lateral unnest(b.dynamic_scopes) v
 join monitor_v2.traffic_scope_catalog c on c.device_id=b.device_id and c.scope_key=v.scope_key
 where b.dynamic_scopes is not null;
revoke all on monitor_v2.traffic_buckets from public,anon,authenticated,service_role;
grant select on monitor_v2.traffic_buckets to authenticated,service_role;
create function monitor_v2.merge_bucket_value(p_old monitor_v2.bucket_value,p_new monitor_v2.bucket_value)
returns monitor_v2.bucket_value language sql immutable security invoker set search_path=pg_catalog as $$
 select case when p_new is null then p_old when p_old is null then p_new else
 row((p_old).rx_bytes+(p_new).rx_bytes,(p_old).tx_bytes+(p_new).tx_bytes,
     (p_old).rx_count+(p_new).rx_count,(p_old).tx_count+(p_new).tx_count,
     (p_old).rx_covered_ms+(p_new).rx_covered_ms,(p_old).tx_covered_ms+(p_new).tx_covered_ms,
     merged.rx,merged.tx,
     (p_old).rx_wall_limited or (p_new).rx_wall_limited or merged.rx<>(p_old).rx_wall+(p_new).rx_wall,
     (p_old).tx_wall_limited or (p_new).tx_wall_limited or merged.tx<>(p_old).tx_wall+(p_new).tx_wall
 )::monitor_v2.bucket_value end
 from (select monitor_v2.coverage_merge((p_old).rx_wall,(p_new).rx_wall) rx,
              monitor_v2.coverage_merge((p_old).tx_wall,(p_new).tx_wall) tx) merged
$$;
revoke execute on function monitor_v2.merge_bucket_value(monitor_v2.bucket_value,monitor_v2.bucket_value) from public,anon,authenticated;
grant execute on function monitor_v2.merge_bucket_value(monitor_v2.bucket_value,monitor_v2.bucket_value) to service_role;
create function monitor_v2.merge_scoped_buckets(p_old monitor_v2.scoped_bucket_value[],p_new monitor_v2.scoped_bucket_value[])
returns monitor_v2.scoped_bucket_value[] language sql immutable security invoker set search_path=pg_catalog as $$
 select case when p_old is null then p_new when p_new is null then p_old else
  (select array_agg(monitor_v2.pack_scoped_bucket(coalesce(a.scope_key,b.scope_key),
     monitor_v2.merge_bucket_value(monitor_v2.unpack_scoped_bucket(a),monitor_v2.unpack_scoped_bucket(b)))
    order by coalesce(a.scope_key,b.scope_key))
   from unnest(p_old) a full join unnest(p_new) b using(scope_key)) end
$$;
revoke execute on function monitor_v2.merge_scoped_buckets(monitor_v2.scoped_bucket_value[],monitor_v2.scoped_bucket_value[]) from public,anon,authenticated;
grant execute on function monitor_v2.merge_scoped_buckets(monitor_v2.scoped_bucket_value[],monitor_v2.scoped_bucket_value[]) to service_role;
-- Preserve intervals crossing a bucket boundary; do not invent a uniform
-- within-interval rate. One such row is normally needed per boundary at most.
create table monitor_v2.traffic_boundary (
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 boot_id uuid not null,boot_key bigint not null,start_ms bigint not null,
 start_at timestamptz not null,end_at timestamptz not null,duration_ms bigint not null check(duration_ms between 1 and 3600000),
 rx_bytes numeric,tx_bytes numeric,wan_rx_bytes numeric,wan_tx_bytes numeric,usbwan_rx_bytes numeric,usbwan_tx_bytes numeric,
 dynamic_scopes monitor_v2.scoped_boundary_value[],
 -- Only genuinely equal interval metadata can share a physical row.
 -- Separate partial unique indexes preserve the old per-scope identity
 -- even when another scope uses different endpoints for the same start.
 -- The FK proves the exact device/boot UUID mapping; the globally
 -- unique anchor key avoids repeating both UUIDs in four indexes.
 foreign key(device_id,boot_id,boot_key) references monitor_v2.boot_anchors(device_id,boot_id,boot_key) on delete cascade,
 primary key(boot_key,start_ms,duration_ms,start_at,end_at),
 check(start_at<end_at),
 check(rx_bytes is not null or tx_bytes is not null or wan_rx_bytes is not null or wan_tx_bytes is not null or usbwan_rx_bytes is not null or usbwan_tx_bytes is not null or dynamic_scopes is not null),
 check(monitor_v2.scoped_boundary_valid(dynamic_scopes)),
 check(rx_bytes>=0 and tx_bytes>=0 and wan_rx_bytes>=0 and wan_tx_bytes>=0 and usbwan_rx_bytes>=0 and usbwan_tx_bytes>=0)
);
create unique index traffic_boundary_combined_identity on monitor_v2.traffic_boundary(boot_key,start_ms) where rx_bytes is not null or tx_bytes is not null;
create unique index traffic_boundary_wan_identity on monitor_v2.traffic_boundary(boot_key,start_ms) where wan_rx_bytes is not null or wan_tx_bytes is not null;
create unique index traffic_boundary_usbwan_identity on monitor_v2.traffic_boundary(boot_key,start_ms) where usbwan_rx_bytes is not null or usbwan_tx_bytes is not null;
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
 scope text not null default 'combined' check(scope in ('combined','wan','usbwan') or scope~'^uplink:[0-9a-f]{32}$'),
 primary key(device_id,scope,received_day)
);
alter table monitor_v2.traffic_boundary enable row level security;
alter table monitor_v2.traffic_unallocated enable row level security;
revoke all on monitor_v2.traffic_boundary,monitor_v2.traffic_unallocated from public,anon,authenticated,service_role;
grant select on monitor_v2.traffic_boundary,monitor_v2.traffic_unallocated to authenticated;
grant select,insert,update,delete on monitor_v2.traffic_unallocated to service_role;
grant select,insert,delete on monitor_v2.traffic_boundary to service_role;
grant update(rx_bytes,tx_bytes,wan_rx_bytes,wan_tx_bytes,usbwan_rx_bytes,usbwan_tx_bytes,dynamic_scopes) on monitor_v2.traffic_boundary to service_role;
grant delete on monitor_v2.traffic_intervals to service_role;
create policy traffic_boundary_owner on monitor_v2.traffic_boundary for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=traffic_boundary.device_id));
create policy traffic_unallocated_owner on monitor_v2.traffic_unallocated for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=traffic_unallocated.device_id));

create function monitor_v2.traffic_scope_known(p_device uuid,p_scope text) returns boolean
language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(p_scope in ('combined','wan','usbwan') or exists(
  select 1 from monitor_v2.traffic_scope_catalog where device_id=p_device and scope=p_scope),false)
$$;
revoke execute on function monitor_v2.traffic_scope_known(uuid,text) from public,anon;
grant execute on function monitor_v2.traffic_scope_known(uuid,text) to authenticated,service_role;

-- Called ONLY within the serialized ingest transaction after overlap admission.
-- Non-null p_end_at means the source confirms synchronized wall time for both
-- interval endpoints; elapsed duration itself is monotonic.
-- Store exact crossing intervals without repeating metadata for matching
-- scopes. A duplicate scope is an error, never an additive update.
-- Distinct metadata remains distinct. Partial unique indexes preserve
-- identity across rows.
create function monitor_v2.store_boundary(p_device uuid,p_boot uuid,p_start bigint,p_start_at timestamptz,p_end_at timestamptz,p_duration bigint,p_rx numeric,p_tx numeric,p_scope text) returns void
language plpgsql security invoker set search_path=pg_catalog as $$
declare k bigint; sk bigint;
begin
 if not monitor_v2.traffic_scope_known(p_device,p_scope) or (p_rx is null and p_tx is null) then
  raise exception 'invalid boundary scope' using errcode='22023';
 end if;
 select boot_key into k from monitor_v2.boot_anchors where device_id=p_device and boot_id=p_boot;
 if not found then raise exception 'unknown boundary boot' using errcode='22023';end if;
 if p_scope like 'uplink:%' then
  select scope_key into strict sk from monitor_v2.traffic_scope_catalog where device_id=p_device and scope=p_scope;
  -- Same boot/start may have distinct endpoints for other identities;
  -- serialize direct service helper calls too, not only normal ingest.
  perform pg_advisory_xact_lock(hashtextextended(k::text||':'||p_start::text,438201));
  if exists(select 1 from monitor_v2.traffic_boundary t cross join lateral unnest(t.dynamic_scopes) v
      where t.boot_key=k and t.start_ms=p_start and v.scope_key=sk) then
   raise exception 'duplicate boundary scope identity' using errcode='23505';
  end if;
  insert into monitor_v2.traffic_boundary as t(device_id,boot_id,boot_key,start_ms,start_at,end_at,duration_ms,dynamic_scopes)
   values(p_device,p_boot,k,p_start,p_start_at,p_end_at,p_duration,
    array[row(sk,p_rx,p_tx)::monitor_v2.scoped_boundary_value])
   on conflict on constraint traffic_boundary_pkey do update set
    dynamic_scopes=coalesce(t.dynamic_scopes,'{}'::monitor_v2.scoped_boundary_value[])||excluded.dynamic_scopes;
  return;
 end if;
 insert into monitor_v2.traffic_boundary as t(device_id,boot_id,boot_key,start_ms,start_at,end_at,duration_ms,
   rx_bytes,tx_bytes,wan_rx_bytes,wan_tx_bytes,usbwan_rx_bytes,usbwan_tx_bytes)
 values(p_device,p_boot,k,p_start,p_start_at,p_end_at,p_duration,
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

-- All present scopes of one admitted observation share its interval.
-- Merge their independent slots in one physical write per covered bucket.
create function monitor_v2.account_traffic_scopes(p_device uuid,p_boot uuid,p_start bigint,p_end bigint,
 p_scopes jsonb,p_start_at timestamptz,p_end_at timestamptz,p_received timestamptz) returns void
language plpgsql security invoker set search_path=pg_catalog as $$
declare duration_ms bigint:=p_end-p_start; start_at timestamptz; bucket_at timestamptz; last_bucket timestamptz;
 contained boolean; lo integer; hi integer; span int4multirange;
 scope_name text; scope_row jsonb; rx numeric; tx numeric;
 delta monitor_v2.bucket_value; combined_delta monitor_v2.bucket_value;
 wan_delta monitor_v2.bucket_value; usbwan_delta monitor_v2.bucket_value;
 dynamic_delta monitor_v2.scoped_bucket_value[]; scope_key_map jsonb:='{}'; sk bigint;
begin
 if jsonb_typeof(p_scopes) is distinct from 'object' or p_scopes='{}'::jsonb or duration_ms is null or duration_ms not between 1 and 3600000 then
  raise exception 'invalid accounting scopes' using errcode='22023';end if;
 for scope_name,scope_row in select key,value from jsonb_each(p_scopes) loop
  if not monitor_v2.traffic_scope_known(p_device,scope_name) or jsonb_typeof(scope_row) is distinct from 'object' then
   raise exception 'invalid accounting scope' using errcode='22023';end if;
  rx:=(scope_row->>'rx_bytes_delta')::numeric;tx:=(scope_row->>'tx_bytes_delta')::numeric;
  if (rx is null and tx is null) or rx<0 or tx<0 or rx<>trunc(rx) or tx<>trunc(tx)
   or rx>18446744073709551615 or tx>18446744073709551615 then
   raise exception 'invalid accounting bytes' using errcode='22023';end if;
  if scope_name like 'uplink:%' then
   select scope_key into strict sk from monitor_v2.traffic_scope_catalog where device_id=p_device and scope=scope_name;
   scope_key_map:=scope_key_map||jsonb_build_object(scope_name,sk);
  end if;
 end loop;
 if p_end_at is null or p_start_at is null then
  for scope_name,scope_row in select key,value from jsonb_each(p_scopes) loop
   rx:=(scope_row->>'rx_bytes_delta')::numeric;tx:=(scope_row->>'tx_bytes_delta')::numeric;
   insert into monitor_v2.traffic_unallocated values(p_device,(p_received at time zone 'UTC')::date,
    coalesce(rx,0),coalesce(tx,0),(rx is not null)::int,(tx is not null)::int,
    case when rx is not null then duration_ms else 0 end,case when tx is not null then duration_ms else 0 end,scope_name)
   on conflict(device_id,scope,received_day) do update set
    rx_bytes=traffic_unallocated.rx_bytes+excluded.rx_bytes,tx_bytes=traffic_unallocated.tx_bytes+excluded.tx_bytes,
    rx_count=traffic_unallocated.rx_count+excluded.rx_count,tx_count=traffic_unallocated.tx_count+excluded.tx_count,
    rx_covered_ms=traffic_unallocated.rx_covered_ms+excluded.rx_covered_ms,tx_covered_ms=traffic_unallocated.tx_covered_ms+excluded.tx_covered_ms;
  end loop;
  return;
 end if;
 if not isfinite(p_start_at) or not isfinite(p_end_at) or p_end_at<=p_start_at
 or p_end_at-p_start_at>interval '1 hour 2 seconds' then
  raise exception 'invalid coverage interval' using errcode='22023';end if;
 start_at:=p_start_at;
 last_bucket:=date_bin(interval '15 minutes',p_end_at-interval '1 microsecond','2000-01-01 UTC'::timestamptz);
 contained:=start_at>=last_bucket;
 if not contained then
  for scope_name,scope_row in select key,value from jsonb_each(p_scopes) loop
   perform monitor_v2.store_boundary(p_device,p_boot,p_start,start_at,p_end_at,duration_ms,
    (scope_row->>'rx_bytes_delta')::numeric,(scope_row->>'tx_bytes_delta')::numeric,scope_name);
  end loop;
 end if;
 -- Only coverage is split across quarter-hours, never exact bytes.
 bucket_at:=date_bin(interval '15 minutes',start_at,'2000-01-01 UTC'::timestamptz);
 while bucket_at<=last_bucket loop
  lo:=ceil(extract(epoch from greatest(start_at,bucket_at)-bucket_at)*1000)::int;
  hi:=floor(extract(epoch from least(p_end_at,bucket_at+interval '15 minutes')-bucket_at)*1000)::int;
  span:=int4multirange(int4range(lo,greatest(lo,hi)));
  combined_delta:=null;wan_delta:=null;usbwan_delta:=null;dynamic_delta:=null;
  for scope_name,scope_row in select key,value from jsonb_each(p_scopes) loop
   rx:=(scope_row->>'rx_bytes_delta')::numeric;tx:=(scope_row->>'tx_bytes_delta')::numeric;
   delta:=row(case when contained then coalesce(rx,0) else 0 end,case when contained then coalesce(tx,0) else 0 end,
    (contained and rx is not null)::int,(contained and tx is not null)::int,
    case when contained and rx is not null then duration_ms else 0 end,
    case when contained and tx is not null then duration_ms else 0 end,
    case when rx is not null then span else '{}'::int4multirange end,
    case when tx is not null then span else '{}'::int4multirange end,false,false)::monitor_v2.bucket_value;
   case scope_name when 'combined' then combined_delta:=delta; when 'wan' then wan_delta:=delta; when 'usbwan' then usbwan_delta:=delta;
    else dynamic_delta:=array_append(dynamic_delta,monitor_v2.pack_scoped_bucket((scope_key_map->>scope_name)::bigint,delta));
   end case;
  end loop;
  insert into monitor_v2.traffic_bucket_sets as t(device_id,bucket,combined,wan,usbwan,dynamic_scopes)
  values(p_device,bucket_at,combined_delta,wan_delta,usbwan_delta,dynamic_delta)
  on conflict(device_id,bucket) do update set
   combined=monitor_v2.merge_bucket_value(t.combined,excluded.combined),
   wan=monitor_v2.merge_bucket_value(t.wan,excluded.wan),
   usbwan=monitor_v2.merge_bucket_value(t.usbwan,excluded.usbwan),
   dynamic_scopes=monitor_v2.merge_scoped_buckets(t.dynamic_scopes,excluded.dynamic_scopes);
  bucket_at:=bucket_at+interval '15 minutes';
 end loop;
end $$;
revoke execute on function monitor_v2.account_traffic_scopes(uuid,uuid,bigint,bigint,jsonb,timestamptz,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function monitor_v2.account_traffic_scopes(uuid,uuid,bigint,bigint,jsonb,timestamptz,timestamptz,timestamptz) to service_role;
-- Single-scope service helper for isolated fixtures and callers.
create function monitor_v2.account_traffic(p_device uuid,p_boot uuid,p_start bigint,p_end bigint,p_rx numeric,p_tx numeric,p_start_at timestamptz,p_end_at timestamptz,p_received timestamptz,p_scope text default 'combined') returns void
language sql security invoker set search_path=pg_catalog as $$
 select monitor_v2.account_traffic_scopes(p_device,p_boot,p_start,p_end,
 jsonb_build_object(p_scope,jsonb_build_object('rx_bytes_delta',p_rx,'tx_bytes_delta',p_tx)),p_start_at,p_end_at,p_received)
$$;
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
 if p_scope is null or (p_scope not in ('combined','wan','usbwan') and p_scope!~'^uplink:[0-9a-f]{32}$') then raise exception 'invalid traffic scope' using errcode='22023';end if;
 if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_from>=p_to or p_to-p_from>interval '401 days' then raise exception 'invalid billing range';end if;
 if not exists(select 1 from monitor_v2.devices where id=p_device) then raise exception 'device not owned' using errcode='42501';end if;
 if not monitor_v2.traffic_scope_known(p_device,p_scope) then raise exception 'unknown traffic scope' using errcode='22023';end if;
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
    case p_scope when 'combined' then rx_bytes when 'wan' then wan_rx_bytes when 'usbwan' then usbwan_rx_bytes end as rx_bytes,
    case p_scope when 'combined' then tx_bytes when 'wan' then wan_tx_bytes when 'usbwan' then usbwan_tx_bytes end as tx_bytes
   from monitor_v2.traffic_boundary where device_id=p_device and end_at>p_from and start_at<p_to and end_at<=p_to+interval '1 hour 2 seconds'
  ) boundary where rx_bytes is not null or tx_bytes is not null
  union all
  select coalesce(v.rx_bytes,0),coalesce(v.tx_bytes,0),(v.rx_bytes is not null)::int,(v.tx_bytes is not null)::int,
   case when v.rx_bytes is not null then b.duration_ms else 0 end,
   case when v.tx_bytes is not null then b.duration_ms else 0 end,
   b.start_at>=p_from and b.end_at<=p_to
  from monitor_v2.traffic_scope_catalog c
  join monitor_v2.traffic_boundary b on b.device_id=c.device_id
  cross join lateral unnest(b.dynamic_scopes) v
  where c.device_id=p_device and c.scope=p_scope and v.scope_key=c.scope_key
   and b.end_at>p_from and b.start_at<p_to and b.end_at<=p_to+interval '1 hour 2 seconds'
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
 select coalesce(sum((select sum(upper(r)-lower(r)) from unnest(case when b.bucket>=p_from and b.bucket+interval '15 minutes'<=elapsed_end then b.rx_wall else b.rx_wall*c.clip end) r)),0)::bigint,
        coalesce(sum((select sum(upper(r)-lower(r)) from unnest(case when b.bucket>=p_from and b.bucket+interval '15 minutes'<=elapsed_end then b.tx_wall else b.tx_wall*c.clip end) r)),0)::bigint,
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
 scope text not null default 'combined' check(scope in ('combined','wan','usbwan') or scope~'^uplink:[0-9a-f]{32}$'),
 primary key(device_id,revision)
);
create index billing_policy_scope on monitor_v2.billing_policies(device_id,scope,revision desc);
alter table monitor_v2.billing_policies enable row level security;
revoke all on monitor_v2.billing_policies from public,anon,authenticated,service_role;
grant select on monitor_v2.billing_policies to authenticated,service_role;
grant insert on monitor_v2.billing_policies to service_role;
create policy billing_policy_owner on monitor_v2.billing_policies for select to authenticated
 using(exists(select 1 from monitor_v2.devices d where d.id=billing_policies.device_id));

-- Owner management gateway must authenticate the owner before calling this
-- service-only function. A caller-supplied owner ID is not a credential.
create function monitor_v2.set_billing_policy(p_owner uuid,p_device uuid,p_expected bigint,p_day integer,p_zone text,p_quota_gb integer default null,p_scope text default 'combined') returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare previous monitor_v2.billing_policies%rowtype; rev bigint; next_rev bigint; effective timestamptz;
begin
 if p_scope is null or (p_scope not in ('combined','wan','usbwan') and p_scope!~'^uplink:[0-9a-f]{32}$')
 or p_day is null or p_day not between 1 and 31 or p_expected is null or p_expected<0
 or (p_quota_gb is not null and p_quota_gb not between 1 and 100000)
 or p_zone is null or length(p_zone)>128 or not exists(select 1 from pg_timezone_names where name=p_zone)
 then raise exception 'invalid billing policy' using errcode='22023';end if;
 -- Same lock as ingestion, including automatic timezone seeding.
 perform 1 from monitor_v2.credentials c join monitor_v2.devices d on d.id=c.device_id
 where d.id=p_device and d.owner_id=p_owner for update of c;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 if not monitor_v2.traffic_scope_known(p_device,p_scope) then raise exception 'unknown traffic scope' using errcode='22023';end if;
 -- The device-wide revision namespace keeps historical cursors unambiguous
 -- while compare-and-swap fences the selected scope (or inherited default).
 select * into previous from monitor_v2.billing_policies where device_id=p_device
 and scope in (p_scope,'combined') order by (scope=p_scope) desc,revision desc limit 1;
 rev:=coalesce(previous.revision,0);
 if rev<>p_expected then raise exception 'billing policy revision conflict' using errcode='40001';end if;
 if previous.scope=p_scope and previous.start_day=p_day and previous.timezone=p_zone and previous.quota_gb is not distinct from p_quota_gb then
  return jsonb_build_object('revision',rev::text,'scope',p_scope,'start_day',p_day,'timezone',p_zone,'effective_at',previous.effective_at);
 end if;
 select coalesce(max(revision),0)+1 into next_rev from monitor_v2.billing_policies where device_id=p_device;
 effective:=clock_timestamp();
 insert into monitor_v2.billing_policies values(p_device,next_rev,p_day,p_zone,effective,p_quota_gb,p_scope);
 return jsonb_build_object('revision',next_rev::text,'scope',p_scope,'start_day',p_day,'timezone',p_zone,'effective_at',effective);
end $$;
revoke execute on function monitor_v2.set_billing_policy(uuid,uuid,bigint,integer,text,integer,text) from public,anon,authenticated;
grant execute on function monitor_v2.set_billing_policy(uuid,uuid,bigint,integer,text,integer,text) to service_role;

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
 if p_scope is null or (p_scope not in ('combined','wan','usbwan') and p_scope!~'^uplink:[0-9a-f]{32}$') then raise exception 'invalid traffic scope' using errcode='22023';end if;
 if p_mode is null or p_mode not in ('calendar_month','billing_cycle') then raise exception 'invalid monthly usage mode' using errcode='22023';end if;
 if p_reference is null or not isfinite(p_reference) or (p_revision is not null and p_revision<0)
 then raise exception 'invalid billing reference' using errcode='22023';end if;
 if not exists(select 1 from monitor_v2.devices where id=p_device) then raise exception 'device not owned' using errcode='42501';end if;
 if not monitor_v2.traffic_scope_known(p_device,p_scope) then raise exception 'unknown traffic scope' using errcode='22023';end if;
 select * into policy from monitor_v2.billing_policies where device_id=p_device
 and scope in (p_scope,'combined')
 and (case when p_revision is null then effective_at<=p_reference else revision=p_revision end)
 order by (scope=p_scope) desc,revision desc limit 1;
 if p_revision>0 and not found then raise exception 'unknown billing revision' using errcode='22023';end if;
 bounds:=monitor_v2.billing_bounds(p_reference,case when p_mode='calendar_month' then 1 else coalesce(policy.start_day,1) end,coalesce(policy.timezone,'Asia/Kolkata'));
 start_at:=(bounds->>'start_at')::timestamptz;end_at:=(bounds->>'end_at')::timestamptz;
 previous_at:=(bounds->>'previous_start_at')::timestamptz;
 return bounds||jsonb_build_object('mode',p_mode,'scope',p_scope,'billing_start_day',coalesce(policy.start_day,1),'quota_gb',case when policy.scope=p_scope then policy.quota_gb else null end,'policy_scope',coalesce(policy.scope,'combined'),'policy_revision',coalesce(policy.revision,0)::text,'policy_effective_at',policy.effective_at,
  'reference',p_reference,'computed_at',statement_timestamp(),
  'current',monitor_v2.traffic_summary(p_device,start_at,end_at,p_scope),
  'previous',monitor_v2.traffic_summary(p_device,previous_at,start_at,p_scope));
end $$;
revoke execute on function monitor_v2.monthly_usage_summary(uuid,text,timestamptz,bigint,text) from public,anon;
grant execute on function monitor_v2.monthly_usage_summary(uuid,text,timestamptz,bigint,text) to authenticated,service_role;

-- Independent local-calendar day history. Never allocate uncertain traffic
-- to days or add overlapping scopes. One owner-authorized statement, no
-- additional tables, writes, or background aggregation. A skipped local
-- calendar date (e.g. a dateline change) is explicitly not a zero-usage day.
create function monitor_v2.daily_usage_history(p_device uuid,p_from date,p_to date,p_zone text,p_scope text default 'combined') returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare d date; a timestamptz; b timestamptz; totals jsonb; rows jsonb:='[]';
begin
 if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
  or p_from<date '1900-01-01' or p_to>date '9999-12-31' or p_to<=p_from or p_to-p_from>31
  or p_zone is null or length(p_zone)>128 or not exists(select 1 from pg_timezone_names where name=p_zone)
  or p_scope is null or (p_scope not in ('combined','wan','usbwan') and p_scope!~'^uplink:[0-9a-f]{32}$')
 then raise exception 'invalid daily usage range' using errcode='22023';end if;
 if not exists(select 1 from monitor_v2.devices where id=p_device)
 then raise exception 'device not owned' using errcode='42501';end if;
 if not monitor_v2.traffic_scope_known(p_device,p_scope) then raise exception 'unknown traffic scope' using errcode='22023';end if;
 for i in 0..p_to-p_from-1 loop
  d:=p_from+i;
  a:=d::timestamp at time zone p_zone;
  b:=(d+1)::timestamp at time zone p_zone;
  totals:=null;
  if b>a then
   -- Unallocated bytes describe ALL retained history, not individual days.
   totals:=monitor_v2.traffic_summary(p_device,a,b,p_scope)-'unallocated_all_retained';
  end if;
  rows:=rows||jsonb_build_array(jsonb_build_object('day',d,'start_at',a,'end_at',b,'totals',totals));
 end loop;
 return jsonb_build_object('device_id',p_device,'scope',p_scope,'timezone',p_zone,'from',p_from,'to',p_to,'computed_at',statement_timestamp(),'rows',rows);
end $$;
revoke execute on function monitor_v2.daily_usage_history(uuid,date,date,text,text) from public,anon;
grant execute on function monitor_v2.daily_usage_history(uuid,date,date,text,text) to authenticated,service_role;

-- All selected baseline identity sequences have now been created.
-- Table RLS does not protect sequences from permissive default ACLs.
revoke all on all sequences in schema monitor_v2 from public,anon,authenticated,service_role;
grant usage,select on all sequences in schema monitor_v2 to service_role;
