-- Isolated V2 transaction prototype. Load after foundation.sql, never in V1.
-- The service role is the only caller; an eventual edge gateway must validate
-- the shared wire schema and redact collector payloads before invoking it.
create table monitor_v2.credentials(
 device_id uuid primary key references monitor_v2.devices(id) on delete cascade,
 token_hash text not null unique check(token_hash~'^[0-9a-f]{64}$'),
 revoked boolean not null default false,
 window_start timestamptz not null default now(),
 window_count integer not null default 0 check(window_count between 0 and 10)
);
create table monitor_v2.boot_anchors(
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 boot_id uuid not null,
 estimated_boot_at timestamptz not null,
 primary key(device_id,boot_id)
);
-- Fingerprints survive raw expiry. Do not prune until the admission cutoff
-- excludes the corresponding boot-relative observations.
create table monitor_v2.item_receipts(
 device_id uuid not null,
 boot_id uuid not null,
 producer_id uuid not null,
 stream text not null,
 seq bigint not null,
 source_ms bigint not null,
 accepted_batch_id uuid not null,
 fingerprint bytea not null check(octet_length(fingerprint)=32),
 primary key(device_id,boot_id,producer_id,stream,seq),
 foreign key(device_id,boot_id,producer_id) references monitor_v2.producers on delete cascade
);
-- Boot-relative total WAN intervals, independent of agent generation.
-- Per-role/interface exact ledger and calendar attribution are subsequent work.
create table monitor_v2.traffic_intervals(
 device_id uuid not null,
 boot_id uuid not null,
 producer_id uuid not null,
 seq bigint not null,
 start_ms bigint not null check(start_ms>=0),
 end_ms bigint not null check(end_ms>start_ms),
 rx_bytes numeric,
 tx_bytes numeric,
 observed_at timestamptz,
 primary key(device_id,boot_id,start_ms),
 foreign key(device_id,boot_id,producer_id) references monitor_v2.producers on delete cascade,
 check(rx_bytes is not null or tx_bytes is not null),
 check(rx_bytes>=0 and rx_bytes<=18446744073709551615 and rx_bytes=trunc(rx_bytes)),
 check(tx_bytes>=0 and tx_bytes<=18446744073709551615 and tx_bytes=trunc(tx_bytes))
);
create table monitor_v2.stream_watermarks(
 device_id uuid not null,
 boot_id uuid not null,
 producer_id uuid not null,
 stream text not null,
 pruned_seq bigint not null,
 primary key(device_id,boot_id,producer_id,stream),
 foreign key(device_id,boot_id,producer_id) references monitor_v2.producers on delete cascade
);
alter table monitor_v2.stream_watermarks enable row level security;
revoke all on monitor_v2.stream_watermarks from public,anon,authenticated,service_role;
grant select,insert,update on monitor_v2.stream_watermarks to service_role;
alter table monitor_v2.credentials enable row level security;
alter table monitor_v2.boot_anchors enable row level security;
alter table monitor_v2.item_receipts enable row level security;
alter table monitor_v2.traffic_intervals enable row level security;
revoke all on monitor_v2.credentials,monitor_v2.boot_anchors,monitor_v2.item_receipts,monitor_v2.traffic_intervals from public,anon,authenticated,service_role;
grant select,insert,update on monitor_v2.credentials to service_role;
grant select,insert on monitor_v2.boot_anchors,monitor_v2.item_receipts,monitor_v2.traffic_intervals to service_role;
grant delete on monitor_v2.item_receipts,monitor_v2.traffic_intervals to service_role;
grant select on monitor_v2.traffic_intervals to authenticated;
create policy traffic_owner on monitor_v2.traffic_intervals for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=traffic_intervals.device_id));

-- Validate and serialize per-device admission by locking its credential row.
-- All writes and the receipt roll back on a malformed/conflicting item.
-- Overlap is explicitly rejected per item, rather than billed twice.
create function monitor_v2.ingest(p_token_hash text,p_batch jsonb) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare
 d uuid; b uuid; g uuid; bid uuid; sent bigint; ts timestamptz:=statement_timestamp();
 admission timestamptz; anchor timestamptz; effective timestamptz; observed timestamptz; quality text;
 cred monitor_v2.credentials%rowtype; prior monitor_v2.receipts%rowtype;
 fingerprint bytea; item_hash bytea; previous_hash bytea;
 item jsonb; v jsonb; accepted jsonb:='[]'; details jsonb:='[]'; outcomes jsonb:='[]';
 stream_id text; n bigint; src bigint; start_at bigint; revision bigint; status_value text;
 rx numeric; tx numeric; idx integer; first_at timestamptz; last_at timestamptz; result jsonb;
begin
 if p_batch is null or p_batch->'schema_version' is distinct from '2'::jsonb
 or jsonb_typeof(p_batch->'items') is distinct from 'array'
 or octet_length(p_batch::text)>98304 then raise exception 'invalid envelope' using errcode='22023';end if;
 if jsonb_array_length(p_batch->'items')>128 then raise exception 'too many items' using errcode='22023';end if;
 if exists(select 1 from jsonb_array_elements(p_batch->'items') j group by j->>'stream',j->>'seq' having count(*)>1) then raise exception 'duplicate item in envelope' using errcode='22023';end if;
 d:=(p_batch->>'device_id')::uuid;b:=(p_batch->>'boot_id')::uuid;
 g:=(p_batch->>'producer_id')::uuid;bid:=(p_batch->>'batch_id')::uuid;sent:=(p_batch->>'sent_uptime_ms')::bigint;
 if d is null or b is null or g is null or bid is null or sent is null or sent not between 0 and 10000000000000 then raise exception 'invalid identity' using errcode='22023';end if;
 select * into cred from monitor_v2.credentials where device_id=d and token_hash=p_token_hash and not revoked for update;
 if not found then raise exception 'invalid credential' using errcode='28000';end if;
 fingerprint:=sha256(convert_to(p_batch::text,'UTF8'));
 select * into prior from monitor_v2.receipts where device_id=d and batch_id=bid;
 if found then
  if prior.fingerprint<>fingerprint then raise exception 'changed batch replay' using errcode='22023';end if;
  return prior.disposition;
 end if;
 admission:=clock_timestamp();
 if cred.window_start>admission-interval '1 minute' and cred.window_count>=10 then raise exception 'rate limited' using errcode='P0001';end if;
 update monitor_v2.credentials set window_start=case when window_start<=admission-interval '1 minute' then admission else window_start end,
 window_count=case when window_start<=admission-interval '1 minute' then 1 else window_count+1 end where device_id=d;
 insert into monitor_v2.boot_anchors values(d,b,ts-sent*interval '1 millisecond') on conflict do nothing;
 select estimated_boot_at into anchor from monitor_v2.boot_anchors where device_id=d and boot_id=b;
 insert into monitor_v2.producers(device_id,boot_id,producer_id) values(d,b,g) on conflict do nothing;
 -- First pass: validate metadata, dedupe, reserve item identity and traffic
 -- interval. Only accepted observations will enter immutable detail blocks.
 for item in select value from jsonb_array_elements(p_batch->'items') loop
  stream_id:=item->>'stream';n:=(item->>'seq')::bigint;src:=(item->>'source_ms')::bigint;
  start_at:=(item->>'interval_start_ms')::bigint;revision:=(item->>'policy_revision')::bigint;
  status_value:=item->>'status';observed:=(item->>'observed_at')::timestamptz;
  if stream_id is null or stream_id not in ('cpu','memory','traffic','temperature','pressure','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health')
   or n is null or n not between 0 and 9007199254740991 or src is null or src not between 0 and sent
   or revision is null or revision not between 0 and 9007199254740991
   or status_value is null or status_value not in ('valid','partial','unavailable','unsupported','skipped')
   or (start_at is not null and (start_at<0 or start_at>=src)) then raise exception 'invalid observation' using errcode='22023';end if;
  item_hash:=sha256(convert_to(item::text,'UTF8'));
  select item_receipts.fingerprint into previous_hash from monitor_v2.item_receipts where device_id=d and boot_id=b and producer_id=g and stream=stream_id and seq=n;
  if found then
   if previous_hash<>item_hash then raise exception 'changed item replay' using errcode='22023';end if;
   outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','duplicate'));continue;
  end if;
  if exists(select 1 from monitor_v2.stream_watermarks w where w.device_id=d and w.boot_id=b and w.producer_id=g and w.stream=stream_id and n<=w.pruned_seq) then
   outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','rejected','reason','pruned_identity'));continue;
  end if;
  -- Anchor cannot move when the service restarts or the same old boot returns.
  effective:=anchor+src*interval '1 millisecond';quality:='estimated';
  if effective<ts-interval '8 days' or effective>ts+interval '5 minutes' then
   outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','rejected','reason','admission_time'));continue;
  end if;
  if observed between ts-interval '8 days' and ts+interval '5 seconds' then effective:=observed;quality:='synchronized';end if;
  v:=item->'values';
  if stream_id in ('cpu','memory','traffic','temperature') and jsonb_typeof(v) is distinct from 'object' then raise exception 'missing typed values' using errcode='22023';end if;
  if stream_id not in ('cpu','memory','traffic','temperature') and jsonb_typeof(item->'detail') is distinct from 'object' then raise exception 'missing collector detail' using errcode='22023';end if;
  if item?'detail' and jsonb_typeof(item->'detail') is distinct from 'object' then raise exception 'invalid detail' using errcode='22023';end if;
  if stream_id='traffic' then
   rx:=(v->>'rx_bytes_delta')::numeric;tx:=(v->>'tx_bytes_delta')::numeric;
   if rx is not null or tx is not null then
    if status_value not in ('valid','partial') or start_at is null or src-start_at>3600000 then raise exception 'invalid traffic interval' using errcode='22023';end if;
    -- Device credential lock serializes all writers, including same-boot
    -- producer restarts. Since accepted intervals are disjoint, the last
    -- interval starting before src is sufficient to test overlap.
    if coalesce((select end_ms>start_at from monitor_v2.traffic_intervals where device_id=d and boot_id=b and start_ms<src order by start_ms desc limit 1),false) then
     outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','rejected','reason','traffic_overlap'));continue;
    end if;
    insert into monitor_v2.traffic_intervals values(d,b,g,n,start_at,src,rx,tx,case when quality='synchronized' then observed end);
   end if;
  end if;
  insert into monitor_v2.item_receipts values(d,b,g,stream_id,n,src,bid,item_hash);
  idx:=null;
  if item?'detail' then
   idx:=jsonb_array_length(details);
   details:=details||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'source_ms',src,'status',status_value,'detail',item->'detail'));
   first_at:=least(first_at,effective);last_at:=greatest(last_at,effective);
  end if;
  accepted:=accepted||jsonb_build_array(jsonb_build_object('item',item,'effective_at',effective,'clock_quality',quality,'offset',idx));
  outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','stored'));
 end loop;
 result:=jsonb_build_object('schema_version',2,'device_id',d,'batch_id',bid,'items',outcomes);
 insert into monitor_v2.receipts values(d,b,g,bid,fingerprint,result,ts);
 if jsonb_array_length(details)>0 then
  insert into monitor_v2.observation_blocks values(d,b,g,bid,first_at,last_at,details);
 end if;
 for item in select value from jsonb_array_elements(accepted) loop
  effective:=(item->>'effective_at')::timestamptz;quality:=item->>'clock_quality';idx:=(item->>'offset')::integer;
  v:=item->'item';stream_id:=v->>'stream';n:=(v->>'seq')::bigint;src:=(v->>'source_ms')::bigint;
  start_at:=(v->>'interval_start_ms')::bigint;revision:=(v->>'policy_revision')::bigint;
  status_value:=v->>'status';observed:=(v->>'observed_at')::timestamptz;item:=v;v:=item->'values';
  if stream_id in ('cpu','memory','traffic','temperature') then
   insert into monitor_v2.sample_core(device_id,boot_id,producer_id,stream,seq,policy_revision,source_ms,interval_start_ms,observed_at,effective_at,received_at,clock_quality,status,cpu_pct,load1,mem_total_kb,mem_available_kb,temp_c,rx_bytes_delta,tx_bytes_delta,block_id)
   values(d,b,g,stream_id,n,revision,src,start_at,observed,effective,ts,quality,status_value,
    (v->>'cpu_pct')::float8,(v->>'load1')::float8,(v->>'mem_total_kb')::bigint,(v->>'mem_available_kb')::bigint,
    (v->>'temp_c')::float8,(v->>'rx_bytes_delta')::numeric,(v->>'tx_bytes_delta')::numeric,case when idx is not null then bid end);
  end if;
  if idx is not null then
   insert into monitor_v2.collector_events(device_id,boot_id,producer_id,stream,seq,source_ms,policy_revision,effective_at,received_at,block_id,item_index,observed_at,interval_start_ms,clock_quality,status)
   values(d,b,g,stream_id,n,src,revision,effective,ts,bid,idx,observed,start_at,quality,status_value);
  end if;
 end loop;
 return result;
end $$;
revoke execute on function monitor_v2.ingest(text,jsonb) from public,anon,authenticated;
grant execute on function monitor_v2.ingest(text,jsonb) to service_role;
