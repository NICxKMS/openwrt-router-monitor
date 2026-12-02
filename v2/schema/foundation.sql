-- V2 isolated schema experiment. Do NOT apply to a hosted project.
-- This is not part of the V1 Supabase migration chain.
create schema monitor_v2;
revoke all on schema monitor_v2 from public,anon,authenticated;
grant usage on schema monitor_v2 to authenticated,service_role;

create table monitor_v2.devices (
 id uuid primary key,
 owner_id uuid not null references auth.users(id),
 name text not null check(length(name) between 1 and 128)
);
create index devices_owner on monitor_v2.devices(owner_id,id);

create table monitor_v2.producers (
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 boot_id uuid not null,
 producer_id uuid not null,
 first_received_at timestamptz not null default now(),
 primary key(device_id,boot_id,producer_id)
);

-- Receipts outlive blocks; receipt cleanup must not reopen old identities.
-- Admission watermark and transactional ingestion are the next implementation gate.
create table monitor_v2.receipts (
 device_id uuid not null,
 boot_id uuid not null,
 producer_id uuid not null,
 batch_id uuid not null,
 fingerprint bytea not null check(octet_length(fingerprint)=32),
 disposition jsonb not null check(jsonb_typeof(disposition)='object'),
 received_at timestamptz not null default now(),
 primary key(device_id,batch_id),
 unique(device_id,boot_id,producer_id,batch_id),
 foreign key(device_id,boot_id,producer_id) references monitor_v2.producers on delete cascade
);

create table monitor_v2.observation_blocks (
 device_id uuid not null,
 boot_id uuid not null,
 producer_id uuid not null,
 batch_id uuid not null,
 first_effective_at timestamptz not null,
 last_effective_at timestamptz not null,
 items jsonb not null,
 primary key(device_id,boot_id,producer_id,batch_id),
 foreign key(device_id,boot_id,producer_id,batch_id) references monitor_v2.receipts(device_id,boot_id,producer_id,batch_id),
 check(first_effective_at<=last_effective_at),
 check(case when jsonb_typeof(items)='array' then jsonb_array_length(items) between 1 and 128 else false end),
 check(octet_length(items::text)<=131072)
);
-- The block payload is immutable to application roles; service cleanup
-- deletes an entire unreferenced block, never edits its records.

create table monitor_v2.sample_core (
 device_id uuid not null,
 boot_id uuid not null,
 producer_id uuid not null,
 stream text not null check(stream in ('cpu','memory','traffic','temperature')),
 seq bigint not null check(seq>=0 and seq<=9007199254740991),
 policy_revision bigint not null check(policy_revision>=0),
 source_ms bigint not null check(source_ms>=0 and source_ms<=9007199254740991),
 interval_start_ms bigint check(interval_start_ms>=0 and interval_start_ms<source_ms),
 observed_at timestamptz,
 effective_at timestamptz not null,
 received_at timestamptz not null default now(),
 clock_quality text not null check(clock_quality in ('synchronized','estimated')),
 status text not null check(status in ('valid','partial','unavailable','unsupported','skipped')),
 cpu_pct double precision check(cpu_pct between 0 and 100),
 load1 double precision check(load1>=0 and load1<'Infinity'::float8),
 mem_total_kb bigint check(mem_total_kb>0),
 mem_available_kb bigint check(mem_available_kb is null or (mem_total_kb is not null and mem_available_kb>=0 and mem_available_kb<=mem_total_kb)),
 temp_c double precision check(temp_c between -100 and 200),
 rx_bytes_delta numeric check(rx_bytes_delta>=0 and rx_bytes_delta<=18446744073709551615 and rx_bytes_delta=trunc(rx_bytes_delta)),
 tx_bytes_delta numeric check(tx_bytes_delta>=0 and tx_bytes_delta<=18446744073709551615 and tx_bytes_delta=trunc(tx_bytes_delta)),
 block_id uuid,
 primary key(device_id,boot_id,producer_id,stream,seq),
 foreign key(device_id,boot_id,producer_id) references monitor_v2.producers on delete cascade,
 foreign key(device_id,boot_id,producer_id,block_id) references monitor_v2.observation_blocks(device_id,boot_id,producer_id,batch_id),
 check(clock_quality<>'synchronized' or observed_at is not null),
 check(stream='cpu' or (cpu_pct is null and load1 is null)),
 check(stream='memory' or (mem_total_kb is null and mem_available_kb is null)),
 check(stream='temperature' or temp_c is null),
 check(stream='traffic' or (rx_bytes_delta is null and tx_bytes_delta is null)),
 check((rx_bytes_delta is null and tx_bytes_delta is null and cpu_pct is null) or interval_start_ms is not null),
 check(status in ('valid','partial') or (cpu_pct is null and load1 is null and mem_total_kb is null and mem_available_kb is null and temp_c is null and rx_bytes_delta is null and tx_bytes_delta is null))
);
create index sample_core_time on monitor_v2.sample_core(device_id,stream,effective_at,boot_id,producer_id,seq);

-- Sparse independent collector observations reference their own block and
-- source time, not a fabricated co-timestamped core sample.
create table monitor_v2.collector_events (
 device_id uuid not null,
 boot_id uuid not null,
 producer_id uuid not null,
 stream text not null check(stream in ('cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health')),
 seq bigint not null check(seq>=0 and seq<=9007199254740991),
 source_ms bigint not null check(source_ms>=0 and source_ms<=9007199254740991),
 policy_revision bigint not null check(policy_revision>=0),
 effective_at timestamptz not null,
 received_at timestamptz not null default now(),
 block_id uuid not null,
 item_index smallint not null check(item_index between 0 and 127),
 observed_at timestamptz,
 interval_start_ms bigint check(interval_start_ms>=0 and interval_start_ms<source_ms),
 clock_quality text not null default 'estimated' check(clock_quality in ('estimated','synchronized')),
 status text not null default 'valid' check(status in ('valid','partial','unavailable','unsupported','skipped')),
 check(clock_quality<>'synchronized' or observed_at is not null),
 primary key(device_id,boot_id,producer_id,stream,seq),
 unique(device_id,boot_id,producer_id,block_id,item_index),
 foreign key(device_id,boot_id,producer_id,block_id) references monitor_v2.observation_blocks(device_id,boot_id,producer_id,batch_id)
);
create index collector_events_time on monitor_v2.collector_events(device_id,stream,effective_at,boot_id,producer_id,seq);

-- User access is read-only and owner-scoped, even in the unexposed schema.
-- No API schema exposure or privileged ingestion function exists yet.
revoke all on all tables in schema monitor_v2 from public,anon,authenticated,service_role;
grant select on monitor_v2.devices,monitor_v2.sample_core,monitor_v2.collector_events,monitor_v2.observation_blocks to authenticated;
grant select,insert,update,delete on monitor_v2.devices,monitor_v2.producers,monitor_v2.sample_core,monitor_v2.collector_events,monitor_v2.receipts to service_role;
grant select,insert,delete on monitor_v2.observation_blocks to service_role;
alter table monitor_v2.devices enable row level security;
alter table monitor_v2.producers enable row level security;
alter table monitor_v2.receipts enable row level security;
alter table monitor_v2.observation_blocks enable row level security;
alter table monitor_v2.sample_core enable row level security;
alter table monitor_v2.collector_events enable row level security;
create policy devices_owner on monitor_v2.devices for select to authenticated using(owner_id=(select auth.uid()));
create policy blocks_owner on monitor_v2.observation_blocks for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=observation_blocks.device_id));
create policy core_owner on monitor_v2.sample_core for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=sample_core.device_id));
create policy events_owner on monitor_v2.collector_events for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=collector_events.device_id));
