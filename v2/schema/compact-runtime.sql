-- Selected V2 compact relational candidate (isolated, not deployable).
-- Do not load alongside foundation.sql/ingest.sql; those are comparison only.
create schema monitor_v2;
revoke all on schema monitor_v2 from public,anon,authenticated;
grant usage on schema monitor_v2 to authenticated,service_role;
create table monitor_v2.devices(
 id uuid primary key,owner_id uuid not null references auth.users(id),
 name text not null check(length(name) between 1 and 128)
);
create index devices_owner on monitor_v2.devices(owner_id,id);
create table monitor_v2.credentials(
 device_id uuid primary key references monitor_v2.devices(id) on delete cascade,
 token_hash text not null unique check(token_hash~'^[0-9a-f]{64}$'),
 revoked boolean not null default false,
 credential_revision bigint not null default 1 check(credential_revision>0),
 window_start timestamptz not null default now(),
 window_count integer not null default 0 check(window_count between 0 and 10),
 registration_day date not null default (now() at time zone 'UTC')::date,
 registration_count integer not null default 0 check(registration_count between 0 and 64),
 -- Bounded rotating quota check; private maintenance cursor.
 quota_scope_cursor text,
 diagnostic_window_start timestamptz not null default now(),
 diagnostic_window_count integer not null default 0 check(diagnostic_window_count between 0 and 10),
 byte_day date not null default (now() at time zone 'UTC')::date,
 admitted_bytes bigint not null default 0 check(admitted_bytes between 0 and 100663296),
 ordinary_bytes bigint not null default 0 check(ordinary_bytes between 0 and 67108864),
 accounting_bytes bigint not null default 0 check(accounting_bytes between 0 and 25165824),
 control_bytes bigint not null default 0 check(control_bytes between 0 and 8388608)
);
-- Observed physical allocation of V2 relations only. A cached advisory
-- bound; does not include V1, WAL, other schemas or future allocations.
create table monitor_v2.storage_health(
 singleton boolean primary key default true check(singleton),
 allocated_bytes bigint not null check(allocated_bytes>=0),
 measured_at timestamptz not null
);
alter table monitor_v2.storage_health enable row level security;
revoke all on monitor_v2.storage_health from public,anon,authenticated,service_role;
grant select,insert,update on monitor_v2.storage_health to service_role;
insert into monitor_v2.storage_health values(true,0,statement_timestamp());
create table monitor_v2.boot_anchors(
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 boot_id uuid not null,estimated_boot_at timestamptz not null,
 -- Exact global surrogate for narrow billing boundary indexes. UUID
 -- identity stays device-scoped and immutable; never hash or truncate it.
 boot_key bigint generated always as identity unique,
 -- Durable one-shot event classification bits, even after incident retention.
 event_flags smallint not null default 0 check(event_flags between 0 and 7),
 primary key(device_id,boot_id),unique(device_id,boot_id,boot_key)
);
create table monitor_v2.producers(
 id bigint generated always as identity primary key,
 device_id uuid not null,boot_id uuid not null,producer_id uuid not null,
 unique(device_id,boot_id,producer_id),unique(device_id,id),
 foreign key(device_id,boot_id) references monitor_v2.boot_anchors on delete cascade
);
create table monitor_v2.receipts(
 id bigint generated always as identity primary key,
 device_id uuid not null,producer_key bigint not null,
 batch_id uuid not null,fingerprint bytea not null check(octet_length(fingerprint)=32),
 -- Canonical JSON text compresses repeated receipt keys more efficiently
 -- than the binary JSONB tree; replay parses exactly the same JSON.
 disposition text not null check(jsonb_typeof(disposition::jsonb)='object'),
 received_at timestamptz not null,
 unique(device_id,batch_id),unique(producer_key,id),
 foreign key(device_id,producer_key) references monitor_v2.producers(device_id,id) on delete cascade
) with (toast_tuple_target=768,autovacuum_vacuum_threshold=200,autovacuum_vacuum_scale_factor=0.05);
create index receipt_time on monitor_v2.receipts(device_id,received_at,id);
-- Explicit recovery fences. These are separate from accepted receipts;
-- a fence cannot be confused with a successful observation commit.
create table monitor_v2.batch_fences(
 device_id uuid not null, batch_id uuid not null, producer_key bigint not null,
 fenced_at timestamptz not null,
 primary key(device_id,batch_id),
 foreign key(device_id,producer_key) references monitor_v2.producers(device_id,id) on delete cascade
);
alter table monitor_v2.batch_fences enable row level security;
revoke all on monitor_v2.batch_fences from public,anon,authenticated,service_role;
grant select,insert,delete on monitor_v2.batch_fences to service_role;
create table monitor_v2.observation_blocks(
 id bigint primary key references monitor_v2.receipts(id) on delete cascade,
 first_effective_at timestamptz not null,last_effective_at timestamptz not null,
 items jsonb not null,
 check(first_effective_at<=last_effective_at),
 check(case when jsonb_typeof(items)='array' then jsonb_array_length(items) between 0 and 128 else false end),
 check(octet_length(items::text)<=131072)
) with (autovacuum_vacuum_threshold=100,autovacuum_vacuum_scale_factor=0.02,
 toast.autovacuum_vacuum_threshold=200,toast.autovacuum_vacuum_scale_factor=0.02);
-- Stable codes are wire-independent storage identifiers. Keep registry
-- parity tested; never reorder or reuse a code for a new stream.
create function monitor_v2.stream_code(p text) returns smallint
language sql immutable security invoker set search_path=pg_catalog as $$
 select array_position(array['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health','structural','logs','critical','diagnostics'],p)::smallint
$$;
create function monitor_v2.stream_name(p smallint) returns text
language sql immutable security invoker set search_path=pg_catalog as $$
 select (array['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health','structural','logs','critical','diagnostics'])[p]
$$;
-- Boot-scoped structural state: repeated heartbeats reference one immutable
-- version. Equality is verified on a matching digest, not assumed.
create table monitor_v2.structural_versions(
 id bigint generated always as identity primary key,
 device_id uuid not null,boot_id uuid not null,
 kind text not null check(kind in ('cadence','timezone','capabilities','package_dependencies','sqm_config','inventory')),
 fingerprint bytea not null check(octet_length(fingerprint)=32),
 payload jsonb not null check(jsonb_typeof(payload)='object' and octet_length(payload::text)<=16384),
 unique(device_id,boot_id,kind,fingerprint),
 unique(device_id,kind,id),
 foreign key(device_id,boot_id) references monitor_v2.boot_anchors on delete cascade
);
create table monitor_v2.observations(
 producer_key bigint not null references monitor_v2.producers(id) on delete cascade,
 seq bigint not null check(seq between 0 and 9007199254740991),
 source_ms bigint not null check(source_ms between 0 and 10000000000000),
 policy_revision bigint not null check(policy_revision between 0 and 9007199254740991),
 effective_at timestamptz not null,
 -- All accepted observations have a matching block (possibly empty).
 -- Reuse the receipt index for both FK checks and block lookups.
 receipt_key bigint not null references monitor_v2.observation_blocks(id),
 interval_start_ms bigint check(interval_start_ms>=0 and interval_start_ms<source_ms),
 interval_start_at timestamptz,observed_at timestamptz,
 structural_id bigint references monitor_v2.structural_versions(id),
 cpu_pct double precision check(cpu_pct between 0 and 100),
 load1 double precision check(load1>=0 and load1<'Infinity'::float8),
 mem_total_kb bigint check(mem_total_kb>0),
 mem_available_kb bigint check(mem_available_kb is null or (mem_total_kb is not null and mem_available_kb between 0 and mem_total_kb)),
 temp_c double precision check(temp_c between -100 and 200),
 stream_id smallint not null check(stream_id between 1 and 21),
 clock_quality smallint not null check(clock_quality in (1,2)),
 status smallint not null check(status between 1 and 5),
 detail_offset smallint check(detail_offset between 0 and 127),
 fingerprint bytea not null check(octet_length(fingerprint)=32),
 rx_bytes_delta numeric check(rx_bytes_delta>=0 and rx_bytes_delta<=18446744073709551615 and rx_bytes_delta=trunc(rx_bytes_delta)),
 tx_bytes_delta numeric check(tx_bytes_delta>=0 and tx_bytes_delta<=18446744073709551615 and tx_bytes_delta=trunc(tx_bytes_delta)),
 primary key(producer_key,stream_id,seq),
 foreign key(producer_key,receipt_key) references monitor_v2.receipts(producer_key,id),
 check(clock_quality<>2 or observed_at is not null),
 check(interval_start_at is null or stream_id=3),
 check(stream_id=1 or (cpu_pct is null and load1 is null)),
 check(stream_id=2 or (mem_total_kb is null and mem_available_kb is null)),
 check(stream_id=3 or (rx_bytes_delta is null and tx_bytes_delta is null)),
 check(stream_id=5 or temp_c is null),
 check((rx_bytes_delta is null and tx_bytes_delta is null and cpu_pct is null) or interval_start_ms is not null),
 check(status in (1,2) or (cpu_pct is null and load1 is null and mem_total_kb is null and mem_available_kb is null and temp_c is null and rx_bytes_delta is null and tx_bytes_delta is null)),
 check(stream_id in (1,2,3,5,18) or detail_offset is not null),
 check((stream_id=18)=(structural_id is not null)),
 check(structural_id is null or detail_offset is null)
) with (autovacuum_vacuum_threshold=500,autovacuum_vacuum_scale_factor=0.02,
 autovacuum_analyze_threshold=500,autovacuum_analyze_scale_factor=0.05);
-- The retention job deletes a few minutes of records at a time. Allow
-- native vacuum to recycle dead tuple/index pages before a full day of
-- deletes accumulates. No table rewrite or scheduler-driven VACUUM.
create index observation_time on monitor_v2.observations(producer_key,stream_id,effective_at,seq);
create index observation_receipt on monitor_v2.observations(receipt_key);
create index observation_structural on monitor_v2.observations(structural_id) where structural_id is not null;
create table monitor_v2.stream_watermarks(
 producer_key bigint not null references monitor_v2.producers(id) on delete cascade,
 stream_id smallint not null,pruned_seq bigint not null,
 primary key(producer_key,stream_id)
);
-- Short-lived exact interval overlap guard. The authoritative long-term
-- ledger is created by compact-billing.sql before ingestion is enabled.
-- Disjoint, maximally coalesced monotonic coverage ranges. Adjacent
-- accepted intervals share a range; never store byte totals twice here.
create table monitor_v2.traffic_intervals(
 device_id uuid not null,boot_id uuid not null,
 start_ms bigint not null check(start_ms>=0),end_ms bigint not null check(end_ms>start_ms),
 scope text not null default 'combined' check(scope in ('combined','wan','usbwan') or scope~'^uplink:[0-9a-f]{32}$' or scope~'^ifindex:[1-9][0-9]{0,9}$'),
 primary key(device_id,boot_id,scope,start_ms),
 foreign key(device_id,boot_id) references monitor_v2.boot_anchors on delete cascade
);
-- Explicit grants, no public API exposure; service-only writes.
do $$
declare t text;
begin
 foreach t in array array['devices','credentials','boot_anchors','producers','receipts','observation_blocks','observations','structural_versions','stream_watermarks','traffic_intervals'] loop
 execute format('alter table monitor_v2.%I enable row level security',t);
 execute format('revoke all on monitor_v2.%I from public,anon,authenticated,service_role',t);
 end loop;
end $$;
grant select on monitor_v2.devices,monitor_v2.producers,monitor_v2.receipts,monitor_v2.observation_blocks,monitor_v2.observations,monitor_v2.traffic_intervals to authenticated;
-- Receipt internals are not owner-visible; owner block and observation
-- access follows producer ownership, no receipt fingerprint/disposition read.
revoke select on monitor_v2.receipts from authenticated;
grant select(id,producer_key,device_id,received_at) on monitor_v2.receipts to authenticated;
grant select,insert,update on monitor_v2.devices,monitor_v2.credentials to service_role;
grant select,insert on monitor_v2.receipts,monitor_v2.structural_versions to service_role;
grant delete on monitor_v2.structural_versions to service_role;
grant select(id,device_id,boot_id,kind,payload) on monitor_v2.structural_versions to authenticated;
grant select,insert on monitor_v2.boot_anchors,monitor_v2.producers,monitor_v2.observation_blocks,monitor_v2.observations,monitor_v2.traffic_intervals to service_role;
grant select,insert,update on monitor_v2.stream_watermarks to service_role;
grant update on monitor_v2.traffic_intervals to service_role;
grant update(event_flags) on monitor_v2.boot_anchors to service_role;
grant delete on monitor_v2.receipts,monitor_v2.observation_blocks,monitor_v2.observations to service_role;
-- Reclamation may null pruned detail offsets but cannot change block identity.
grant update(items,first_effective_at,last_effective_at) on monitor_v2.observation_blocks to service_role;
grant usage,select on all sequences in schema monitor_v2 to service_role;
revoke execute on function monitor_v2.stream_code(text),monitor_v2.stream_name(smallint) from public,anon;
grant execute on function monitor_v2.stream_code(text),monitor_v2.stream_name(smallint) to authenticated,service_role;
create policy devices_owner on monitor_v2.devices for select to authenticated using(owner_id=(select auth.uid()));
create policy producer_owner on monitor_v2.producers for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=producers.device_id));
create policy receipt_owner on monitor_v2.receipts for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=receipts.device_id));
create policy observation_owner on monitor_v2.observations for select to authenticated using(exists(select 1 from monitor_v2.producers p where p.id=observations.producer_key));
-- A bounded reclaim may leave an empty orphan block for another pass.
-- Never expose its stale payload through direct owner table reads.
create policy block_owner on monitor_v2.observation_blocks for select to authenticated using(
 exists(select 1 from monitor_v2.receipts r where r.id=observation_blocks.id)
 and exists(select 1 from monitor_v2.observations o where o.receipt_key=observation_blocks.id and o.detail_offset is not null));
create policy structural_owner on monitor_v2.structural_versions for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=structural_versions.device_id));
create policy traffic_owner on monitor_v2.traffic_intervals for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=traffic_intervals.device_id));
-- Fingerprints are internal. Grant only the columns needed for readable
-- history; owners cannot inspect hashes through direct table access.
revoke select on monitor_v2.observations from authenticated;
grant select(producer_key,stream_id,seq,source_ms,interval_start_ms,policy_revision,interval_start_at,observed_at,effective_at,clock_quality,status,receipt_key,detail_offset,structural_id,cpu_pct,load1,mem_total_kb,mem_available_kb,temp_c,rx_bytes_delta,tx_bytes_delta) on monitor_v2.observations to authenticated;
