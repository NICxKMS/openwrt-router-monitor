-- A malformed/stale clock claim cannot discard exact monotonic bytes.
-- This is source-reported evidence, not cryptographic clock attestation.
create function monitor_v2.traffic_clock_valid(p_proof jsonb,p_start bigint,p_end bigint) returns boolean
language plpgsql immutable security invoker set search_path=pg_catalog as $$
declare a bigint; b bigint; epoch_pattern text:='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
begin
 if jsonb_typeof(p_proof) is distinct from 'object' or p_start is null or p_end is null then return false;end if;
 if (select count(*) from jsonb_object_keys(p_proof))<>4
 or jsonb_typeof(p_proof->'start_epoch') is distinct from 'string'
 or jsonb_typeof(p_proof->'end_epoch') is distinct from 'string'
 or p_proof->>'start_epoch' !~ epoch_pattern
 or p_proof->>'start_epoch' is distinct from p_proof->>'end_epoch'
 or jsonb_typeof(p_proof->'start_sync_ms') is distinct from 'number'
 or jsonb_typeof(p_proof->'end_sync_ms') is distinct from 'number'
 or p_proof->>'start_sync_ms' !~ '^(0|[1-9][0-9]{0,12})$'
 or p_proof->>'end_sync_ms' !~ '^(0|[1-9][0-9]{0,12})$' then return false;end if;
 a:=(p_proof->>'start_sync_ms')::bigint;b:=(p_proof->>'end_sync_ms')::bigint;
 return a<=p_start and b>=a and b<=p_end and p_start-a<=1800000 and p_end-b<=1800000;
end $$;
revoke execute on function monitor_v2.traffic_clock_valid(jsonb,bigint,bigint) from public,anon,authenticated;
grant execute on function monitor_v2.traffic_clock_valid(jsonb,bigint,bigint) to service_role;

create function monitor_v2.ingest(p_token_hash text,p_batch jsonb) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare
 d uuid; b uuid; g uuid; bid uuid; pk bigint; rk bigint; sc smallint; sent bigint; ts timestamptz;
 anchor timestamptz; effective timestamptz; observed timestamptz; wall_start timestamptz; quality text;
 cred monitor_v2.credentials%rowtype; prior monitor_v2.receipts%rowtype;
 fingerprint bytea; item_hash bytea; previous_hash bytea;
 item jsonb; v jsonb; accepted jsonb:='[]'; details jsonb:='[]'; outcomes jsonb:='[]';
 stream_id text; n bigint; src bigint; start_at bigint; revision bigint; status_value text;
 rx numeric; tx numeric; scopes jsonb; guard_scopes jsonb; role_rows jsonb; expected_scopes jsonb; expected_count integer; seen_indices bigint[]; role_name text; role_row jsonb; role_rx numeric; role_tx numeric; sum_rx numeric; sum_tx numeric; left_start bigint; left_end bigint; right_end bigint; idx integer; batch_bytes integer; ordinary_cost integer; traffic_cost integer; overhead integer; charged_bytes integer; charged_ordinary integer; charged_accounting integer; charged_control integer; shed_ordinary boolean; allocated bigint; measured timestamptz; today date; sid bigint; structural_payload jsonb; structural_hash bytea; structural_kind text; first_at timestamptz; last_at timestamptz; result jsonb;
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
 -- Admission and diagnostic expiry must reflect time after lock wait.
 ts:=clock_timestamp();
 fingerprint:=sha256(convert_to(p_batch::text,'UTF8'));
 select * into prior from monitor_v2.receipts where device_id=d and batch_id=bid;
 if found then
  if prior.fingerprint<>fingerprint then raise exception 'changed batch replay' using errcode='22023';end if;
  return prior.disposition::jsonb;
 end if;
 if exists(select 1 from monitor_v2.batch_fences where device_id=d and batch_id=bid) then
  raise exception 'batch fenced' using errcode='22023';
 end if;
 if cred.window_start>ts-interval '1 minute' and cred.window_count>=10 then raise exception 'rate limited' using errcode='P0001';end if;
 -- Distinct daily charged-JSON pools: 64 MiB ordinary payload, 24 MiB
 -- accounting, 8 MiB control (heartbeat/rejected ordinary-only batches).
 -- Ordinary-only traffic cannot consume accounting capacity. This is
 -- not a physical allocation cap or a limit on incoming wire bytes.
 batch_bytes:=octet_length(p_batch::text);today:=(ts at time zone 'UTC')::date;
 select allocated_bytes,measured_at into allocated,measured from monitor_v2.storage_health where singleton;
 if allocated is null then raise exception 'storage budget unavailable' using errcode='P0001';end if;
 if allocated>=335544320 then raise exception 'storage budget hard limit' using errcode='P0001';end if;
 select coalesce(sum(octet_length(j::text)) filter(where j->>'stream' is distinct from 'traffic'),0)::int,
  coalesce(sum(octet_length(j::text)) filter(where j->>'stream'='traffic'),0)::int
 into ordinary_cost,traffic_cost from jsonb_array_elements(p_batch->'items') j;
 -- Allow for persisted per-item disposition in addition to JSON envelope.
 overhead:=batch_bytes-ordinary_cost-traffic_cost+128*jsonb_array_length(p_batch->'items');
 shed_ordinary:=allocated>=167772160 or measured<ts-interval '15 minutes' or
  (case when cred.byte_day=today then cred.ordinary_bytes else 0 end)+ordinary_cost+
  (case when traffic_cost=0 then overhead else 0 end)>67108864;
 charged_ordinary:=case when shed_ordinary then 0 else ordinary_cost+
  (case when traffic_cost=0 and ordinary_cost>0 then overhead else 0 end) end;
 charged_accounting:=case when traffic_cost>0 then traffic_cost+overhead else 0 end;
 charged_control:=case when traffic_cost=0 and (shed_ordinary or ordinary_cost=0) then overhead else 0 end;
 charged_bytes:=charged_ordinary+charged_accounting+charged_control;
 if (case when cred.byte_day=today then cred.admitted_bytes else 0 end)+charged_bytes>100663296
 or (case when cred.byte_day=today then cred.accounting_bytes else 0 end)+charged_accounting>25165824
 or (case when cred.byte_day=today then cred.control_bytes else 0 end)+charged_control>8388608 then
  raise exception 'daily ingress byte quota' using errcode='P0001';end if;
 update monitor_v2.credentials set window_start=case when window_start<=ts-interval '1 minute' then ts else window_start end,
 window_count=case when window_start<=ts-interval '1 minute' then 1 else window_count+1 end,
 admitted_bytes=case when byte_day=today then admitted_bytes+charged_bytes else charged_bytes end,
 ordinary_bytes=case when byte_day=today then ordinary_bytes+charged_ordinary else charged_ordinary end,
 accounting_bytes=case when byte_day=today then accounting_bytes+charged_accounting else charged_accounting end,
 control_bytes=case when byte_day=today then control_bytes+charged_control else charged_control end,byte_day=today where device_id=d;
 select estimated_boot_at into anchor from monitor_v2.boot_anchors where device_id=d and boot_id=b;
 select id into pk from monitor_v2.producers where device_id=d and boot_id=b and producer_id=g;
 if pk is null or anchor is null then raise exception 'producer not registered' using errcode='22023';end if;
 -- First pass: validate metadata, dedupe, reserve item identity and traffic
 -- interval. Only accepted observations will enter immutable detail blocks.
 for item in select value from jsonb_array_elements(p_batch->'items') loop
  stream_id:=item->>'stream';n:=(item->>'seq')::bigint;src:=(item->>'source_ms')::bigint;
  start_at:=(item->>'interval_start_ms')::bigint;revision:=(item->>'policy_revision')::bigint;
  status_value:=item->>'status';observed:=(item->>'observed_at')::timestamptz;
  if stream_id is null or stream_id not in ('cpu','memory','traffic','temperature','pressure','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health','structural','logs','critical','diagnostics')
   or n is null or n not between 0 and 9007199254740991 or src is null or src not between 0 and sent
   or revision is null or revision not between 0 and 9007199254740991
   or status_value is null or status_value not in ('valid','partial','unavailable','unsupported','skipped')
   or (start_at is not null and (start_at<0 or start_at>=src)) then raise exception 'invalid observation' using errcode='22023';end if;
  sc:=monitor_v2.stream_code(stream_id);
  item_hash:=sha256(convert_to(item::text,'UTF8'));
  select o.fingerprint into previous_hash from monitor_v2.observations o where o.producer_key=pk and o.stream_id=sc and o.seq=n;
  if found then
   if previous_hash<>item_hash then raise exception 'changed item replay' using errcode='22023';end if;
   outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','duplicate'));continue;
  end if;
  if exists(select 1 from monitor_v2.stream_watermarks w where w.producer_key=pk and w.stream_id=sc and n<=w.pruned_seq) then
   outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','rejected','reason','pruned_identity'));continue;
  end if;
  if shed_ordinary and stream_id<>'traffic' then
   if stream_id='diagnostics' then
    update monitor_v2.diagnostic_requests r set failed_at=ts,failure_reason='capacity_priority'
    where r.device_id=d and r.id=(item->'detail'->>'request_id')::uuid and r.kind=item->'detail'->>'kind'
    and r.producer_key=pk and r.claimed_ms<=src and r.completed_at is null and r.cancelled_at is null and r.failed_at is null
    and r.expires_at>ts and exists(select 1 from monitor_v2.device_live l where l.device_id=d and l.active_producer_key=pk);
   end if;
   outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','rejected','reason','capacity_priority'));continue;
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
   wall_start:=(item->>'interval_start_at')::timestamptz;
   -- Require two actual reported endpoints and matching monotonic duration.
   -- This tests internal consistency, not externally trusted clock truth.
   if quality='synchronized' and (wall_start is null or not isfinite(wall_start)
      or wall_start>=observed or start_at is null
      or abs(extract(epoch from observed-wall_start)*1000-(src-start_at))>2000
      or abs(extract(epoch from observed-(anchor+src*interval '1 millisecond')))>120
      or abs(extract(epoch from wall_start-(anchor+start_at*interval '1 millisecond')))>120
      or not monitor_v2.traffic_clock_valid(item->'detail'->'clock_proof',start_at,src)) then
    quality:='estimated';effective:=anchor+src*interval '1 millisecond';
   end if;
   if item->'detail'?'uplink_scope_ids' and
    (not (v?'rx_bytes_delta' and v?'tx_bytes_delta') or (select count(*) from jsonb_object_keys(v))<>2) then
    raise exception 'invalid aggregate counters' using errcode='22023';end if;
   rx:=(v->>'rx_bytes_delta')::numeric;tx:=(v->>'tx_bytes_delta')::numeric;
   role_rows:=item->'detail'->'uplinks';expected_scopes:=item->'detail'->'uplink_scope_ids';
   scopes:='{}';sum_rx:=0;sum_tx:=0;seen_indices:='{}';
   if expected_scopes is not null then
    if jsonb_typeof(expected_scopes) is distinct from 'array' or jsonb_typeof(role_rows) is distinct from 'object' then
     raise exception 'invalid configured uplink membership' using errcode='22023';end if;
    expected_count:=jsonb_array_length(expected_scopes);
    if expected_count not between 0 and 4 or exists(select 1 from jsonb_array_elements(expected_scopes) j
       where jsonb_typeof(j)<>'string' or j#>>'{}' !~ '^uplink:[0-9a-f]{32}$')
       or (select count(distinct j) from jsonb_array_elements(expected_scopes) j)<>expected_count then
     raise exception 'invalid configured uplink membership' using errcode='22023';end if;
    -- Dynamic combined values must have canonical decimal encodings.
    if exists(select 1 from jsonb_each(v) j where j.key in ('rx_bytes_delta','tx_bytes_delta') and j.value<>'null'::jsonb
       and (jsonb_typeof(j.value)<>'string' or j.value#>>'{}' !~ '^(0|[1-9][0-9]{0,19})$')) then
     raise exception 'invalid aggregate counters' using errcode='22023';end if;
   end if;
   if role_rows is not null then
    if jsonb_typeof(role_rows) is distinct from 'object' then raise exception 'invalid uplink counters' using errcode='22023';end if;
    for role_name,role_row in select key,value from jsonb_each(role_rows) loop
     if (case when expected_scopes is null then role_name not in ('wan','usbwan') else not (expected_scopes ? role_name) end)
      or jsonb_typeof(role_row) is distinct from 'object'
      or (select count(*) from jsonb_object_keys(role_row))<>3
      or jsonb_typeof(role_row->'ifindex') is distinct from 'number'
      or role_row->>'ifindex' !~ '^[1-9][0-9]{0,9}$'
      or jsonb_typeof(role_row->'rx_bytes_delta') is distinct from 'string'
      or jsonb_typeof(role_row->'tx_bytes_delta') is distinct from 'string'
      or role_row->>'rx_bytes_delta' !~ '^(0|[1-9][0-9]{0,19})$'
      or role_row->>'tx_bytes_delta' !~ '^(0|[1-9][0-9]{0,19})$'
      then raise exception 'invalid uplink counters' using errcode='22023';end if;
     role_rx:=(role_row->>'rx_bytes_delta')::numeric;role_tx:=(role_row->>'tx_bytes_delta')::numeric;
     if (role_row->>'ifindex')::bigint>2147483647 or role_rx>18446744073709551615 or role_tx>18446744073709551615 then raise exception 'invalid uplink counters' using errcode='22023';end if;
     if (role_row->>'ifindex')::bigint=any(seen_indices) then raise exception 'shared uplink device' using errcode='22023';end if;
     seen_indices:=array_append(seen_indices,(role_row->>'ifindex')::bigint);
     sum_rx:=sum_rx+role_rx;sum_tx:=sum_tx+role_tx;
     scopes:=scopes||jsonb_build_object(role_name,role_row);
    end loop;
    if expected_scopes is not null then
     if rx is distinct from (case when expected_count>0 and cardinality(seen_indices)=expected_count and sum_rx<=18446744073709551615 then sum_rx end)
       or tx is distinct from (case when expected_count>0 and cardinality(seen_indices)=expected_count and sum_tx<=18446744073709551615 then sum_tx end)
       or (status_value='valid' and (rx is null or tx is null)) then
      raise exception 'aggregate differs from configured membership' using errcode='22023';end if;
    elsif (rx is not null and (scopes='{}' or rx<>sum_rx)) or (tx is not null and (scopes='{}' or tx<>sum_tx)) then raise exception 'aggregate differs from uplink counters' using errcode='22023';end if;
   end if;
   if rx is not null or tx is not null then scopes:=scopes||jsonb_build_object('combined',v);end if;
   guard_scopes:=scopes;
   -- Fence every explicitly observed physical interface, including fixed
   -- role rows. Switching between legacy and dynamic scope identities (or
   -- between legacy roles) cannot account the same partial interval twice
   -- merely because no combined total was available. Unscoped aggregates
   -- without physical evidence keep their existing combined-only guard.
   if cardinality(seen_indices)>0 then
    guard_scopes:=guard_scopes||coalesce((select jsonb_object_agg('ifindex:'||i::text,'{}'::jsonb) from unnest(seen_indices) i),'{}'::jsonb);
   end if;
   if scopes<>'{}' then
    if status_value not in ('valid','partial') or start_at is null or src-start_at>3600000 then raise exception 'invalid traffic interval' using errcode='22023';end if;
    -- Test every affected scope before mutating any. Reject the entire
    -- observation on overlap, never leave one scope partially committed.
    if exists(select 1 from jsonb_object_keys(guard_scopes) k(scope)
      cross join lateral (select t.end_ms from monitor_v2.traffic_intervals t
       where device_id=d and boot_id=b and t.scope=k.scope and t.start_ms<src order by t.start_ms desc limit 1) guard
      where guard.end_ms>start_at) then
     outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','rejected','reason','traffic_overlap'));continue;
    end if;
   end if;
   if expected_scopes is not null then
    insert into monitor_v2.traffic_scope_catalog(device_id,scope,first_received_at)
     select d,j,ts from jsonb_array_elements_text(expected_scopes) j
     where not exists(select 1 from monitor_v2.traffic_scope_catalog c where c.device_id=d and c.scope=j)
     on conflict(device_id,scope) do nothing;
   end if;
   if scopes<>'{}' then
    for role_name,role_row in select key,value from jsonb_each(guard_scopes) loop
     -- All writers hold the same credential lock; merge touching ranges
     -- independently per scope. Never add role totals to combined.
     select t.start_ms,t.end_ms into left_start,left_end from monitor_v2.traffic_intervals t
      where device_id=d and boot_id=b and t.scope=role_name and t.start_ms<src order by t.start_ms desc limit 1;
     select t.end_ms into right_end from monitor_v2.traffic_intervals t
      where device_id=d and boot_id=b and t.scope=role_name and t.start_ms=src;
     if left_end=start_at then
      if right_end is not null then
       delete from monitor_v2.traffic_intervals t where device_id=d and boot_id=b and t.scope=role_name and t.start_ms=src;
      end if;
      update monitor_v2.traffic_intervals t set end_ms=coalesce(right_end,src)
       where device_id=d and boot_id=b and t.scope=role_name and t.start_ms=left_start;
     elsif right_end is not null then
      update monitor_v2.traffic_intervals t set start_ms=start_at
       where device_id=d and boot_id=b and t.scope=role_name and t.start_ms=src;
     else
      insert into monitor_v2.traffic_intervals values(d,b,start_at,src,role_name);
     end if;
    end loop;
    perform monitor_v2.account_traffic_scopes(d,b,start_at,src,scopes,case when quality='synchronized' then wall_start end,case when quality='synchronized' then observed end,ts);
   end if;
  end if;
  idx:=null;sid:=null;
  if sc>=18 and (status_value<>'valid' or start_at is not null or item?'values') then
   raise exception 'invalid event metadata' using errcode='22023';end if;
  if sc=21 then
   -- Match exactly one unexpired request, claimed by the current producer,
   -- with a capture source at or after claim. Duplicate identities were
   -- handled earlier. This update rolls back if any later insert fails.
   update monitor_v2.diagnostic_requests r set completed_at=ts,result_seq=n,
    failed_at=case when item->'detail'->'snapshot'->>'status'='unavailable_or_oversize' then ts end,
    failure_reason=case when item->'detail'->'snapshot'->>'status'='unavailable_or_oversize' then 'capture_unavailable' end
    where r.device_id=d and r.id=(item->'detail'->>'request_id')::uuid
    and r.kind=item->'detail'->>'kind' and r.producer_key=pk and r.claimed_ms<=src
    and r.completed_at is null and r.cancelled_at is null and r.failed_at is null and r.expires_at>ts
    and exists(select 1 from monitor_v2.device_live l where l.device_id=d and l.active_producer_key=pk);
   if not found then
    outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','rejected','reason','diagnostic_request'));continue;
   end if;
  end if;
  if sc=18 then
   structural_kind:=item->'detail'->>'kind';structural_payload:=item->'detail'->'payload';
   if structural_kind is null or structural_kind not in ('cadence','timezone','capabilities','package_dependencies','sqm_config','inventory')
     or jsonb_typeof(structural_payload) is distinct from 'object' then raise exception 'invalid structural event' using errcode='22023';end if;
   structural_hash:=sha256(convert_to(structural_payload::text,'UTF8'));
   insert into monitor_v2.structural_versions(device_id,boot_id,kind,fingerprint,payload)
    values(d,b,structural_kind,structural_hash,structural_payload) on conflict do nothing;
   select id into sid from monitor_v2.structural_versions
    where device_id=d and boot_id=b and kind=structural_kind and structural_versions.fingerprint=structural_hash and payload=structural_payload;
   if sid is null then raise exception 'structural digest conflict' using errcode='22023';end if;
  elsif item?'detail' then
   if jsonb_typeof(item->'detail') is distinct from 'object' then raise exception 'invalid detail object' using errcode='22023';end if;
   idx:=jsonb_array_length(details);
   -- The referenced observation already stores stream, sequence, source
   -- time and quality. Keep the original readable detail object only.
   details:=details||jsonb_build_array(item->'detail');
   first_at:=least(first_at,effective);last_at:=greatest(last_at,effective);
  end if;
  accepted:=accepted||jsonb_build_array(jsonb_build_object('item',item,'effective_at',effective,'clock_quality',quality,'offset',idx,'structural_id',sid));
  outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','stored'));
 end loop;
 result:=jsonb_build_object('schema_version',2,'device_id',d,'batch_id',bid,'items',outcomes);
 insert into monitor_v2.receipts(device_id,producer_key,batch_id,fingerprint,disposition,received_at) values(d,pk,bid,fingerprint,result::text,ts) returning id into rk;
 -- An accepted observation always references its batch's block. A
 -- detail-free batch has an empty block, not an invented detail item.
 -- Receipt-only heartbeats/rejections/duplicates still need no block.
 if jsonb_array_length(accepted)>0 then
  if jsonb_array_length(details)=0 then
   select min((a->>'effective_at')::timestamptz),max((a->>'effective_at')::timestamptz)
    into first_at,last_at from jsonb_array_elements(accepted) a;
  end if;
  insert into monitor_v2.observation_blocks values(rk,first_at,last_at,details);
 end if;
 for item in select value from jsonb_array_elements(accepted) loop
  effective:=(item->>'effective_at')::timestamptz;quality:=item->>'clock_quality';idx:=(item->>'offset')::integer;sid:=(item->>'structural_id')::bigint;
  v:=item->'item';stream_id:=v->>'stream';n:=(v->>'seq')::bigint;src:=(v->>'source_ms')::bigint;
  start_at:=(v->>'interval_start_ms')::bigint;revision:=(v->>'policy_revision')::bigint;
  status_value:=v->>'status';observed:=(v->>'observed_at')::timestamptz;item:=v;v:=item->'values';
  insert into monitor_v2.observations(producer_key,stream_id,seq,source_ms,interval_start_ms,policy_revision,interval_start_at,observed_at,effective_at,clock_quality,status,receipt_key,detail_offset,structural_id,fingerprint,cpu_pct,load1,mem_total_kb,mem_available_kb,temp_c,rx_bytes_delta,tx_bytes_delta)
  values(pk,monitor_v2.stream_code(stream_id),n,src,start_at,revision,case when stream_id='traffic' then (item->>'interval_start_at')::timestamptz end,observed,effective,
   case when quality='synchronized' then 2 else 1 end,array_position(array['valid','partial','unavailable','unsupported','skipped'],status_value),rk,idx,sid,sha256(convert_to(item::text,'UTF8')),
   (v->>'cpu_pct')::float8,(v->>'load1')::float8,(v->>'mem_total_kb')::bigint,(v->>'mem_available_kb')::bigint,
   (v->>'temp_c')::float8,(v->>'rx_bytes_delta')::numeric,(v->>'tx_bytes_delta')::numeric);
 end loop;
 perform monitor_v2.accumulate_rollups(d,rk);
 perform monitor_v2.publish_live(d,pk,rk,ts);
 perform monitor_v2.evaluate_alerts(d,pk,rk,ts);
 return result;
end $$;
revoke execute on function monitor_v2.ingest(text,jsonb) from public,anon,authenticated;
grant execute on function monitor_v2.ingest(text,jsonb) to service_role;

-- A volatile hint is deliberately outside the stored immutable receipt.
-- Ingest authenticates and holds the credential row lock until commit.
-- The partial open-request index bounds this lookup; never claim here.
create function monitor_v2.ingest_with_diagnostic_hint(p_token_hash text,p_batch jsonb) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare receipt jsonb; pending boolean;
begin
 receipt:=monitor_v2.ingest(p_token_hash,p_batch);
 select exists(
  select 1 from monitor_v2.device_live l join monitor_v2.producers p on p.id=l.active_producer_key
  join monitor_v2.diagnostic_requests r on r.device_id=l.device_id
  where l.device_id=(p_batch->>'device_id')::uuid
   and p.boot_id=(p_batch->>'boot_id')::uuid and p.producer_id=(p_batch->>'producer_id')::uuid
   and r.completed_at is null and r.cancelled_at is null and r.failed_at is null
   and r.expires_at>clock_timestamp()
 ) into pending;
 return jsonb_build_object('receipt',receipt,'diagnostic_pending',pending);
end $$;
revoke execute on function monitor_v2.ingest_with_diagnostic_hint(text,jsonb) from public,anon,authenticated;
grant execute on function monitor_v2.ingest_with_diagnostic_hint(text,jsonb) to service_role;



-- Serialize with ingest, registration and maintenance under the same
-- credential lock. An existing receipt wins; otherwise permanently fence
-- the old batch ID for the supported retry horizon.
create function monitor_v2.recover_batch(p_token_hash text,p_device uuid,p_boot uuid,p_producer uuid,p_batch_id uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz; c monitor_v2.credentials%rowtype; pk bigint;
 prior monitor_v2.receipts%rowtype; fenced bigint;
begin
 if p_device is null or p_boot is null or p_producer is null or p_batch_id is null then
  raise exception 'invalid recovery identity' using errcode='22023';end if;
 select * into c from monitor_v2.credentials where device_id=p_device and token_hash=p_token_hash and not revoked for update;
 if not found then raise exception 'invalid credential' using errcode='28000';end if;
 -- Use the current admission window, not the pre-lock statement time.
 ts:=clock_timestamp();
 select id into pk from monitor_v2.producers where device_id=p_device and boot_id=p_boot and producer_id=p_producer;
 if pk is null then raise exception 'producer not registered' using errcode='22023';end if;
 select * into prior from monitor_v2.receipts where device_id=p_device and batch_id=p_batch_id;
 if found then
  if prior.producer_key<>pk then raise exception 'recovery identity conflict' using errcode='22023';end if;
  return prior.disposition::jsonb;
 end if;
 select producer_key into fenced from monitor_v2.batch_fences where device_id=p_device and batch_id=p_batch_id;
 if found then
  if fenced<>pk then raise exception 'recovery identity conflict' using errcode='22023';end if;
 else
  if c.window_start>ts-interval '1 minute' and c.window_count>=10 then raise exception 'rate limited' using errcode='P0001';end if;
  if (select count(*) from monitor_v2.batch_fences where device_id=p_device)>=256 then raise exception 'recovery quota' using errcode='P0001';end if;
  insert into monitor_v2.batch_fences values(p_device,p_batch_id,pk,ts);
  update monitor_v2.credentials set window_start=case when window_start<=ts-interval '1 minute' then ts else window_start end,
   window_count=case when window_start<=ts-interval '1 minute' then 1 else window_count+1 end where device_id=p_device;
 end if;
 return jsonb_build_object('schema_version',2,'device_id',p_device,'batch_id',p_batch_id,'abandoned',true);
end $$;
revoke execute on function monitor_v2.recover_batch(text,uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function monitor_v2.recover_batch(text,uuid,uuid,uuid,uuid) to service_role;
