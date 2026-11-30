create function monitor_v2.ingest(p_token_hash text,p_batch jsonb) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare
 d uuid; b uuid; g uuid; bid uuid; pk bigint; rk bigint; sc smallint; sent bigint; ts timestamptz:=statement_timestamp();
 anchor timestamptz; effective timestamptz; observed timestamptz; quality text;
 cred monitor_v2.credentials%rowtype; prior monitor_v2.receipts%rowtype;
 fingerprint bytea; item_hash bytea; previous_hash bytea;
 item jsonb; v jsonb; accepted jsonb:='[]'; details jsonb:='[]'; outcomes jsonb:='[]';
 stream_id text; n bigint; src bigint; start_at bigint; revision bigint; status_value text;
 rx numeric; tx numeric; left_start bigint; left_end bigint; right_end bigint; idx integer; batch_bytes integer; today date; sid bigint; structural_payload jsonb; structural_hash bytea; structural_kind text; first_at timestamptz; last_at timestamptz; result jsonb;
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
 if cred.window_start>ts-interval '1 minute' and cred.window_count>=10 then raise exception 'rate limited' using errcode='P0001';end if;
 -- Expanded JSON admission, not physical storage accounting.
 batch_bytes:=octet_length(p_batch::text);today:=(ts at time zone 'UTC')::date;
 if (case when cred.byte_day=today then cred.admitted_bytes else 0 end)+batch_bytes>100663296 then
  raise exception 'daily ingress byte quota' using errcode='P0001';end if;
 update monitor_v2.credentials set window_start=case when window_start<=ts-interval '1 minute' then ts else window_start end,
 window_count=case when window_start<=ts-interval '1 minute' then 1 else window_count+1 end,
 admitted_bytes=case when byte_day=today then admitted_bytes+batch_bytes else batch_bytes end,byte_day=today where device_id=d;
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
    select t.start_ms,t.end_ms into left_start,left_end
     from monitor_v2.traffic_intervals t where device_id=d and boot_id=b and t.start_ms<src
     order by t.start_ms desc limit 1;
    if left_end>start_at then
     outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','rejected','reason','traffic_overlap'));continue;
    end if;
    -- Both neighbors are checked under the credential lock. Touching
    -- endpoints merge, gaps are never filled unless a real interval arrives.
    select t.end_ms into right_end from monitor_v2.traffic_intervals t
     where device_id=d and boot_id=b and t.start_ms=src;
    if left_end=start_at then
     if right_end is not null then
      delete from monitor_v2.traffic_intervals t where device_id=d and boot_id=b and t.start_ms=src;
     end if;
     update monitor_v2.traffic_intervals t set end_ms=coalesce(right_end,src)
      where device_id=d and boot_id=b and t.start_ms=left_start;
    elsif right_end is not null then
     update monitor_v2.traffic_intervals t set start_ms=start_at
      where device_id=d and boot_id=b and t.start_ms=src;
    else
     insert into monitor_v2.traffic_intervals values(d,b,start_at,src);
    end if;
    perform monitor_v2.account_traffic(d,b,start_at,src,rx,tx,case when quality='synchronized' then observed end,ts);
   end if;
  end if;
  idx:=null;sid:=null;
  if sc>=18 and (status_value<>'valid' or start_at is not null or item?'values') then
   raise exception 'invalid event metadata' using errcode='22023';end if;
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
   idx:=jsonb_array_length(details);
   details:=details||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'source_ms',src,'status',status_value,'detail',item->'detail'));
   first_at:=least(first_at,effective);last_at:=greatest(last_at,effective);
  end if;
  accepted:=accepted||jsonb_build_array(jsonb_build_object('item',item,'effective_at',effective,'clock_quality',quality,'offset',idx,'structural_id',sid));
  outcomes:=outcomes||jsonb_build_array(jsonb_build_object('stream',stream_id,'seq',n,'status','stored'));
 end loop;
 result:=jsonb_build_object('schema_version',2,'device_id',d,'batch_id',bid,'items',outcomes);
 insert into monitor_v2.receipts(device_id,producer_key,batch_id,fingerprint,disposition,received_at) values(d,pk,bid,fingerprint,result,ts) returning id into rk;
 if jsonb_array_length(details)>0 then
  insert into monitor_v2.observation_blocks values(rk,first_at,last_at,details);
 end if;
 for item in select value from jsonb_array_elements(accepted) loop
  effective:=(item->>'effective_at')::timestamptz;quality:=item->>'clock_quality';idx:=(item->>'offset')::integer;sid:=(item->>'structural_id')::bigint;
  v:=item->'item';stream_id:=v->>'stream';n:=(v->>'seq')::bigint;src:=(v->>'source_ms')::bigint;
  start_at:=(v->>'interval_start_ms')::bigint;revision:=(v->>'policy_revision')::bigint;
  status_value:=v->>'status';observed:=(v->>'observed_at')::timestamptz;item:=v;v:=item->'values';
  insert into monitor_v2.observations(producer_key,stream_id,seq,source_ms,interval_start_ms,policy_revision,observed_at,effective_at,clock_quality,status,receipt_key,detail_offset,structural_id,fingerprint,cpu_pct,load1,mem_total_kb,mem_available_kb,temp_c,rx_bytes_delta,tx_bytes_delta)
  values(pk,monitor_v2.stream_code(stream_id),n,src,start_at,revision,observed,effective,
   case when quality='synchronized' then 2 else 1 end,array_position(array['valid','partial','unavailable','unsupported','skipped'],status_value),rk,idx,sid,sha256(convert_to(item::text,'UTF8')),
   (v->>'cpu_pct')::float8,(v->>'load1')::float8,(v->>'mem_total_kb')::bigint,(v->>'mem_available_kb')::bigint,
   (v->>'temp_c')::float8,(v->>'rx_bytes_delta')::numeric,(v->>'tx_bytes_delta')::numeric);
 end loop;
 perform monitor_v2.accumulate_rollups(d,rk);
 perform monitor_v2.publish_live(d,pk,rk,ts);
 return result;
end $$;
revoke execute on function monitor_v2.ingest(text,jsonb) from public,anon,authenticated;
grant execute on function monitor_v2.ingest(text,jsonb) to service_role;
