-- Selected compact V2: active producer registration, narrow live state.
-- Load after compact-runtime.sql. Only a live hello can change the active
-- generation; ingestion from registered retired generations is historical.
create table monitor_v2.device_live(
 device_id uuid primary key references monitor_v2.devices(id) on delete cascade,
 active_producer_key bigint not null,
 state_revision bigint not null default 1,
 commit_revision bigint not null default 0,
 retention_epoch bigint not null default 0,
 last_receipt_at timestamptz,
 last_active_receipt_at timestamptz,
 summary jsonb not null default '{}' check(jsonb_typeof(summary)='object'),
 foreign key(device_id,active_producer_key) references monitor_v2.producers(device_id,id)
);
create table monitor_v2.collector_latest(
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 stream_id smallint not null check(stream_id between 1 and 17),
 producer_key bigint not null,seq bigint not null,source_ms bigint not null,
 interval_start_ms bigint,observed_at timestamptz,effective_at timestamptz not null,
 clock_quality smallint not null,status smallint not null,
 policy_revision bigint not null,commit_revision bigint not null,
 values_json jsonb,detail jsonb,
 primary key(device_id,stream_id),
 foreign key(device_id,producer_key) references monitor_v2.producers(device_id,id)
);
-- One durable pointer per kind; no duplicate payload, survives raw expiry.
create table monitor_v2.structural_latest(
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 kind text not null,structural_id bigint not null,
 producer_key bigint not null,seq bigint not null,source_ms bigint not null,
 effective_at timestamptz not null,commit_revision bigint not null,
 primary key(device_id,kind),
 foreign key(device_id,kind,structural_id) references monitor_v2.structural_versions(device_id,kind,id),
 foreign key(device_id,producer_key) references monitor_v2.producers(device_id,id)
);
alter table monitor_v2.structural_latest enable row level security;
revoke all on monitor_v2.structural_latest from public,anon,authenticated,service_role;
grant select on monitor_v2.structural_latest to authenticated;
grant select,insert,update,delete on monitor_v2.structural_latest to service_role;
create policy structural_latest_owner on monitor_v2.structural_latest for select to authenticated
 using(exists(select 1 from monitor_v2.devices d where d.id=structural_latest.device_id));

alter table monitor_v2.device_live enable row level security;
alter table monitor_v2.collector_latest enable row level security;
revoke all on monitor_v2.device_live,monitor_v2.collector_latest from public,anon,authenticated,service_role;
grant select on monitor_v2.device_live,monitor_v2.collector_latest to authenticated;
grant select,insert,update,delete on monitor_v2.device_live,monitor_v2.collector_latest to service_role;
create policy device_live_owner on monitor_v2.device_live for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=device_live.device_id));
create policy collector_latest_owner on monitor_v2.collector_latest for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=collector_latest.device_id));

create function monitor_v2.register_producer(p_token_hash text,p_device uuid,p_boot uuid,p_producer uuid,p_uptime_ms bigint) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz:=statement_timestamp(); pk bigint; current_key bigint; active_boot uuid;
 known_boot boolean; cred monitor_v2.credentials%rowtype;
begin
 if p_device is null or p_boot is null or p_producer is null or p_uptime_ms is null or p_uptime_ms not between 0 and 10000000000000 then raise exception 'invalid registration' using errcode='22023';end if;
 select * into cred from monitor_v2.credentials where device_id=p_device and token_hash=p_token_hash and not revoked for update;
 if not found then raise exception 'invalid credential' using errcode='28000';end if;
 select l.active_producer_key,p.boot_id into current_key,active_boot from monitor_v2.device_live l join monitor_v2.producers p on p.id=l.active_producer_key where l.device_id=p_device;
 select id into pk from monitor_v2.producers where device_id=p_device and boot_id=p_boot and producer_id=p_producer;
 if found then return jsonb_build_object('active',pk=current_key,'producer_key',pk::text);end if;
 select exists(select 1 from monitor_v2.boot_anchors where device_id=p_device and boot_id=p_boot) into known_boot;
 if known_boot and active_boot is distinct from p_boot then raise exception 'retired boot cannot register' using errcode='22023';end if;
 if cred.window_start>ts-interval '1 minute' and cred.window_count>=10 then raise exception 'rate limited' using errcode='P0001';end if;
 update monitor_v2.credentials set window_start=case when window_start<=ts-interval '1 minute' then ts else window_start end,
 window_count=case when window_start<=ts-interval '1 minute' then 1 else window_count+1 end where device_id=p_device;
 insert into monitor_v2.boot_anchors values(p_device,p_boot,ts-p_uptime_ms*interval '1 millisecond') on conflict do nothing;
 insert into monitor_v2.producers(device_id,boot_id,producer_id) values(p_device,p_boot,p_producer) returning id into pk;
 if active_boot is distinct from p_boot then
  delete from monitor_v2.collector_latest where device_id=p_device;
  delete from monitor_v2.structural_latest where device_id=p_device;
 end if;
 insert into monitor_v2.device_live(device_id,active_producer_key) values(p_device,pk)
 on conflict(device_id) do update set active_producer_key=excluded.active_producer_key,
 state_revision=device_live.state_revision+1,last_active_receipt_at=null,
 summary=case when active_boot is distinct from p_boot then '{}'::jsonb else device_live.summary end;
 return jsonb_build_object('active',true,'producer_key',pk::text);
end $$;
revoke execute on function monitor_v2.register_producer(text,uuid,uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function monitor_v2.register_producer(text,uuid,uuid,uuid,bigint) to service_role;

-- One write per changed stream in a batch; an inactive producer is allowed
-- to extend history, never to replace live state. Details stay off live row.
create function monitor_v2.publish_live(p_device uuid,p_producer bigint,p_commit bigint,p_received timestamptz) returns void
language plpgsql security invoker set search_path=pg_catalog as $$
declare active_key bigint; summary_json jsonb;
begin
 select active_producer_key into active_key from monitor_v2.device_live where device_id=p_device;
 if active_key is null then raise exception 'producer not registered' using errcode='22023';end if;
 if active_key=p_producer then
  insert into monitor_v2.structural_latest(device_id,kind,structural_id,producer_key,seq,source_ms,effective_at,commit_revision)
  select distinct on(v.kind) p_device,v.kind,v.id,o.producer_key,o.seq,o.source_ms,o.effective_at,p_commit
  from monitor_v2.observations o join monitor_v2.structural_versions v on v.id=o.structural_id
  where o.receipt_key=p_commit and o.stream_id=18
  order by v.kind,o.source_ms desc,o.seq desc
  on conflict(device_id,kind) do update set structural_id=excluded.structural_id,producer_key=excluded.producer_key,
   seq=excluded.seq,source_ms=excluded.source_ms,effective_at=excluded.effective_at,commit_revision=excluded.commit_revision
  where (excluded.source_ms,excluded.producer_key,excluded.seq)>(structural_latest.source_ms,structural_latest.producer_key,structural_latest.seq);
  insert into monitor_v2.collector_latest(device_id,stream_id,producer_key,seq,source_ms,interval_start_ms,observed_at,effective_at,clock_quality,status,policy_revision,commit_revision,values_json,detail)
  select distinct on(o.stream_id) p_device,o.stream_id,o.producer_key,o.seq,o.source_ms,o.interval_start_ms,o.observed_at,o.effective_at,o.clock_quality,o.status,o.policy_revision,p_commit,
   case o.stream_id when 1 then jsonb_build_object('cpu_pct',o.cpu_pct,'load1',o.load1)
    when 2 then jsonb_build_object('mem_total_kb',o.mem_total_kb,'mem_available_kb',o.mem_available_kb)
    when 3 then jsonb_build_object('rx_bytes_delta',o.rx_bytes_delta::text,'tx_bytes_delta',o.tx_bytes_delta::text)
    when 5 then jsonb_build_object('temp_c',o.temp_c) end,
   b.items->o.detail_offset->'detail'
  from monitor_v2.observations o left join monitor_v2.observation_blocks b on b.id=o.block_key
  where o.receipt_key=p_commit and o.stream_id<=17
  order by o.stream_id,o.source_ms desc,o.seq desc
  on conflict(device_id,stream_id) do update set
   producer_key=excluded.producer_key,seq=excluded.seq,source_ms=excluded.source_ms,interval_start_ms=excluded.interval_start_ms,
   observed_at=excluded.observed_at,effective_at=excluded.effective_at,clock_quality=excluded.clock_quality,status=excluded.status,
   policy_revision=excluded.policy_revision,commit_revision=excluded.commit_revision,values_json=excluded.values_json,detail=excluded.detail
  where (excluded.source_ms,excluded.producer_key,excluded.seq)>(collector_latest.source_ms,collector_latest.producer_key,collector_latest.seq);
  select coalesce(jsonb_object_agg(monitor_v2.stream_name(stream_id),jsonb_build_object(
   'revision',commit_revision::text,'producer_key',producer_key::text,'source_ms',source_ms,'effective_at',effective_at,
   'clock_quality',clock_quality,'status',status,'values',values_json)),'{}') into summary_json
  from monitor_v2.collector_latest where device_id=p_device;
 end if;
 update monitor_v2.device_live set commit_revision=p_commit,state_revision=state_revision+1,last_receipt_at=p_received,
 last_active_receipt_at=case when active_key=p_producer then p_received else last_active_receipt_at end,
 summary=case when active_key=p_producer then summary_json else summary end where device_id=p_device;
end $$;
revoke execute on function monitor_v2.publish_live(uuid,bigint,bigint,timestamptz) from public,anon,authenticated;
grant execute on function monitor_v2.publish_live(uuid,bigint,bigint,timestamptz) to service_role;

-- Bounded current structural state independent of raw history retention.
create function monitor_v2.current_structure(p_device uuid) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_object_agg(l.kind,jsonb_build_object('payload',v.payload,'source_ms',l.source_ms,
  'effective_at',l.effective_at,'revision',l.commit_revision::text,'producer_key',l.producer_key::text)),'{}'::jsonb)
 from monitor_v2.structural_latest l join monitor_v2.structural_versions v on v.id=l.structural_id
 where l.device_id=p_device
$$;
revoke execute on function monitor_v2.current_structure(uuid) from public,anon;
grant execute on function monitor_v2.current_structure(uuid) to authenticated,service_role;
