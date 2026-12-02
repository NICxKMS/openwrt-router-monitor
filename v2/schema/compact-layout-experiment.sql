-- Benchmark-only alternative, populated from the actual ingestion prototype.
-- No runtime migration. Numeric internal keys replace repeated UUID triplets.
create schema compact;
create table compact.producers (
 id bigint generated always as identity primary key,
 device_id uuid not null,boot_id uuid not null,producer_id uuid not null,
 unique(device_id,boot_id,producer_id)
);
create table compact.receipts (
 id bigint generated always as identity primary key,
 producer_key bigint not null references compact.producers(id),
 batch_id uuid not null, fingerprint bytea not null,disposition jsonb not null,
 received_at timestamptz not null,
 unique(producer_key,batch_id),unique(producer_key,id)
);
create index compact_receipt_time on compact.receipts(producer_key,received_at);
create table compact.blocks (
 id bigint primary key references compact.receipts(id),
 first_effective_at timestamptz not null,last_effective_at timestamptz not null,
 items jsonb not null
);
create table compact.observations (
 producer_key bigint not null references compact.producers(id),
 stream_id smallint not null,
 seq bigint not null,source_ms bigint not null,
 interval_start_ms bigint,policy_revision bigint not null,
 observed_at timestamptz,effective_at timestamptz not null,
 clock_quality smallint not null,status smallint not null,
 receipt_key bigint not null,
 detail_offset smallint,
 block_key bigint generated always as (case when detail_offset is not null then receipt_key end) stored references compact.blocks(id),
 fingerprint bytea not null,
 cpu_pct double precision,load1 double precision,
 mem_total_kb bigint,mem_available_kb bigint,temp_c double precision,
 rx_bytes_delta numeric,tx_bytes_delta numeric,
 primary key(producer_key,stream_id,seq),
 foreign key(producer_key,receipt_key) references compact.receipts(producer_key,id)
);
create index compact_observation_time on compact.observations(producer_key,stream_id,effective_at,seq);
create index compact_observation_receipt on compact.observations(receipt_key);
create index compact_observation_block on compact.observations(block_key) where block_key is not null;
insert into compact.producers(device_id,boot_id,producer_id) select device_id,boot_id,producer_id from monitor_v2.producers;
insert into compact.receipts(producer_key,batch_id,fingerprint,disposition,received_at)
 select p.id,r.batch_id,r.fingerprint,r.disposition,r.received_at from monitor_v2.receipts r join compact.producers p using(device_id,boot_id,producer_id);
insert into compact.blocks select r.id,b.first_effective_at,b.last_effective_at,b.items from monitor_v2.observation_blocks b
 join compact.producers p using(device_id,boot_id,producer_id)
 join compact.receipts r on r.producer_key=p.id and r.batch_id=b.batch_id;
insert into compact.observations(producer_key,stream_id,seq,source_ms,interval_start_ms,policy_revision,observed_at,effective_at,clock_quality,status,receipt_key,detail_offset,fingerprint,cpu_pct,load1,mem_total_kb,mem_available_kb,temp_c,rx_bytes_delta,tx_bytes_delta)
 select p.id,array_position(array['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health'],i.stream),
 i.seq,i.source_ms,coalesce(c.interval_start_ms,e.interval_start_ms),coalesce(c.policy_revision,e.policy_revision),
 coalesce(c.observed_at,e.observed_at),coalesce(c.effective_at,e.effective_at),
 array_position(array['estimated','synchronized'],coalesce(c.clock_quality,e.clock_quality)),
 array_position(array['valid','partial','unavailable','unsupported','skipped'],coalesce(c.status,e.status)),
 r.id,e.item_index,i.fingerprint,c.cpu_pct,c.load1,c.mem_total_kb,c.mem_available_kb,c.temp_c,c.rx_bytes_delta,c.tx_bytes_delta
 from monitor_v2.item_receipts i join compact.producers p using(device_id,boot_id,producer_id)
 join compact.receipts r on r.producer_key=p.id and r.batch_id=i.accepted_batch_id
 left join monitor_v2.sample_core c using(device_id,boot_id,producer_id,stream,seq)
 left join monitor_v2.collector_events e using(device_id,boot_id,producer_id,stream,seq)
 order by r.id,i.stream,i.seq;
