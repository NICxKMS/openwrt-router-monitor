-- Selected compact V2: active producer registration, narrow live state.
-- Load after compact-runtime.sql. Only a live hello can change the active
-- generation; ingestion from registered retired generations is historical.
create table monitor_v2.device_live(
 device_id uuid primary key references monitor_v2.devices(id) on delete cascade,
 active_producer_key bigint not null,
 state_revision bigint not null default 1,
 structure_revision bigint not null default 1,
 commit_revision bigint not null default 0,
 retention_epoch bigint not null default 0,
 -- Ordinary raw/billing retention must not invalidate unrelated rollup data.
 rollup_epoch bigint not null default 0,
 last_receipt_at timestamptz,
 last_active_receipt_at timestamptz,
 registered_at timestamptz not null default statement_timestamp(),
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

create function monitor_v2.register_producer(p_token_hash text,p_device uuid,p_boot uuid,p_producer uuid,p_uptime_ms bigint,p_precharged boolean default false) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz; pk bigint; current_key bigint; active_boot uuid;
 known_boot boolean; cred monitor_v2.credentials%rowtype; today date; allocated bigint; measured timestamptz;
begin
 if p_device is null or p_boot is null or p_producer is null or p_uptime_ms is null or p_uptime_ms not between 0 and 10000000000000 then raise exception 'invalid registration' using errcode='22023';end if;
 select * into cred from monitor_v2.credentials where device_id=p_device and token_hash=p_token_hash and not revoked for update;
 if not found then raise exception 'invalid credential' using errcode='28000';end if;
 ts:=clock_timestamp();
 select l.active_producer_key,p.boot_id into current_key,active_boot from monitor_v2.device_live l join monitor_v2.producers p on p.id=l.active_producer_key where l.device_id=p_device;
 select id into pk from monitor_v2.producers where device_id=p_device and boot_id=p_boot and producer_id=p_producer;
 if found then return jsonb_build_object('active',pk=current_key,'producer_key',pk::text);end if;
 select exists(select 1 from monitor_v2.boot_anchors where device_id=p_device and boot_id=p_boot) into known_boot;
 if known_boot and active_boot is distinct from p_boot then raise exception 'retired boot cannot register' using errcode='22023';end if;
 -- Bound durable identities without forgetting a retired boot or producer.
 -- Known identities returned above are exempt. The credential row lock
 -- serializes all new registrations, including confirmed challenges.
 today:=(ts at time zone 'UTC')::date;
 if cred.registration_day=today and cred.registration_count>=64 then
  raise exception 'registration daily quota' using errcode='P0001';end if;
 -- Indexed, bounded lookup against actual identities, not a resettable
 -- credential counter. 32768 identities/device is a conservative lifetime
 -- ceiling; hitting it requires explicit owner recovery, never auto-pruning.
 if exists(select 1 from monitor_v2.producers where device_id=p_device order by boot_id,producer_id offset 32767 limit 1) then
  raise exception 'registration identity quota' using errcode='P0001';end if;
 select allocated_bytes,measured_at into allocated,measured from monitor_v2.storage_health where singleton;
 if allocated is null or measured<ts-interval '15 minutes' then
  raise exception 'registration storage budget unavailable' using errcode='P0001';end if;
 if allocated>=335544320 then raise exception 'registration storage budget hard limit' using errcode='P0001';end if;

 -- Preparation already reserved admission for this challenge. Charging
 -- again can strand the tenth registration at the window boundary.
 if p_precharged is not true then
  if cred.window_start>ts-interval '1 minute' and cred.window_count>=10 then raise exception 'rate limited' using errcode='P0001';end if;
  update monitor_v2.credentials set window_start=case when window_start<=ts-interval '1 minute' then ts else window_start end,
  window_count=case when window_start<=ts-interval '1 minute' then 1 else window_count+1 end where device_id=p_device;
 end if;
 update monitor_v2.credentials set registration_count=case when registration_day=today then registration_count+1 else 1 end,registration_day=today where device_id=p_device;
 insert into monitor_v2.boot_anchors(device_id,boot_id,estimated_boot_at) values(p_device,p_boot,ts-p_uptime_ms*interval '1 millisecond') on conflict do nothing;
 insert into monitor_v2.producers(device_id,boot_id,producer_id) values(p_device,p_boot,p_producer) returning id into pk;
 if active_boot is distinct from p_boot then
  delete from monitor_v2.collector_latest where device_id=p_device;
  delete from monitor_v2.structural_latest where device_id=p_device;
 end if;
 insert into monitor_v2.device_live(device_id,active_producer_key) values(p_device,pk)
 on conflict(device_id) do update set active_producer_key=excluded.active_producer_key,
 state_revision=device_live.state_revision+1,
 structure_revision=device_live.structure_revision+case when active_boot is distinct from p_boot then 1 else 0 end,
 last_active_receipt_at=null,registered_at=ts,
 summary=case when active_boot is distinct from p_boot then '{}'::jsonb else device_live.summary end;
 -- Registration is credential/challenge-fenced; only a newly accepted
 -- distinct boot is a reboot event. Receipt time is not exact boot time.
 if active_boot is not null and active_boot is distinct from p_boot then
  insert into monitor_v2.alert_incidents(device_id,metric,event_boot_id,event_time_quality,opened_at,resolved_at)
  values(p_device,'reboot',p_boot,'receipt_inferred',ts,ts);
 end if;
 return jsonb_build_object('active',true,'producer_key',pk::text);
end $$;
revoke execute on function monitor_v2.register_producer(text,uuid,uuid,uuid,bigint,boolean) from public,anon,authenticated;
grant execute on function monitor_v2.register_producer(text,uuid,uuid,uuid,bigint,boolean) to service_role;

-- A fresh challenge binds registration to the active generation observed
-- by the server at challenge creation. Delayed confirmations cannot replace
-- a generation registered in the meantime. One outstanding challenge/device.
create table monitor_v2.registration_challenges(
 device_id uuid primary key references monitor_v2.devices(id) on delete cascade,
 challenge uuid not null,boot_id uuid not null,producer_id uuid not null,
 expected_active bigint,uptime_ms bigint not null,issued_at timestamptz not null
);
alter table monitor_v2.registration_challenges enable row level security;
revoke all on monitor_v2.registration_challenges from public,anon,authenticated,service_role;
grant select,insert,update,delete on monitor_v2.registration_challenges to service_role;
create function monitor_v2.prepare_registration(p_token_hash text,p_device uuid,p_boot uuid,p_producer uuid,p_uptime_ms bigint) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz; c monitor_v2.credentials%rowtype; active bigint; ch uuid:=gen_random_uuid();
begin
 if p_device is null or p_boot is null or p_producer is null or p_uptime_ms is null or p_uptime_ms not between 0 and 10000000000000 then raise exception 'invalid registration' using errcode='22023';end if;
 select * into c from monitor_v2.credentials where device_id=p_device and token_hash=p_token_hash and not revoked for update;
 if not found then raise exception 'invalid credential' using errcode='28000';end if;
 ts:=clock_timestamp();
 if c.window_start>ts-interval '1 minute' and c.window_count>=10 then raise exception 'rate limited' using errcode='P0001';end if;
 update monitor_v2.credentials set window_start=case when window_start<=ts-interval '1 minute' then ts else window_start end,
 window_count=case when window_start<=ts-interval '1 minute' then 1 else window_count+1 end where device_id=p_device;
 select active_producer_key into active from monitor_v2.device_live where device_id=p_device;
 insert into monitor_v2.registration_challenges values(p_device,ch,p_boot,p_producer,active,p_uptime_ms,ts)
 on conflict(device_id) do update set challenge=excluded.challenge,boot_id=excluded.boot_id,producer_id=excluded.producer_id,
 expected_active=excluded.expected_active,uptime_ms=excluded.uptime_ms,issued_at=excluded.issued_at;
 return jsonb_build_object('challenge',ch);
end $$;
create function monitor_v2.confirm_registration(p_token_hash text,p_device uuid,p_boot uuid,p_producer uuid,p_uptime_ms bigint,p_challenge uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz; r monitor_v2.registration_challenges%rowtype; active bigint; pk bigint;
begin
 perform 1 from monitor_v2.credentials where device_id=p_device and token_hash=p_token_hash and not revoked for update;
 if not found then raise exception 'invalid credential' using errcode='28000';end if;
 -- Enforce expiry after waiting for the credential lock.
 ts:=clock_timestamp();
 select active_producer_key into active from monitor_v2.device_live where device_id=p_device;
 select id into pk from monitor_v2.producers where device_id=p_device and boot_id=p_boot and producer_id=p_producer;
 -- A lost confirmation response can never reactivate a retired generation.
 if pk is not null then return jsonb_build_object('active',pk=active,'producer_key',pk::text);end if;
 select * into r from monitor_v2.registration_challenges where device_id=p_device;
 if not found or p_challenge is null or r.challenge<>p_challenge or r.boot_id is distinct from p_boot or r.producer_id is distinct from p_producer
 or r.expected_active is distinct from active or r.issued_at<ts-interval '60 seconds'
 or p_uptime_ms is null or p_uptime_ms<r.uptime_ms or p_uptime_ms-r.uptime_ms>90000 then
  raise exception 'registration challenge expired or superseded' using errcode='40001';end if;
 delete from monitor_v2.registration_challenges where device_id=p_device;
 return monitor_v2.register_producer(p_token_hash,p_device,p_boot,p_producer,p_uptime_ms,true);
end $$;
revoke execute on function monitor_v2.prepare_registration(text,uuid,uuid,uuid,bigint),monitor_v2.confirm_registration(text,uuid,uuid,uuid,bigint,uuid) from public,anon,authenticated;
grant execute on function monitor_v2.prepare_registration(text,uuid,uuid,uuid,bigint),monitor_v2.confirm_registration(text,uuid,uuid,uuid,bigint,uuid) to service_role;

-- One write per changed stream in a batch; an inactive producer is allowed
-- to extend history, never to replace live state. Details stay off live row.
create function monitor_v2.publish_live(p_device uuid,p_producer bigint,p_commit bigint,p_received timestamptz) returns void
language plpgsql security invoker set search_path=pg_catalog as $$
declare active_key bigint; summary_json jsonb; structure_changed boolean:=false;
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
  structure_changed:=found;
  -- Seed default billing calendar from a validated router timezone only
  -- when no owner policy exists. Later zone changes are explicit edits.
  insert into monitor_v2.billing_policies(device_id,revision,start_day,timezone,effective_at)
  select p_device,(select coalesce(max(revision),0)+1 from monitor_v2.billing_policies where device_id=p_device),1,v.payload->>'zone',p_received
  from monitor_v2.structural_latest l join monitor_v2.structural_versions v on v.id=l.structural_id
  where l.device_id=p_device and l.kind='timezone' and l.commit_revision=p_commit
   and exists(select 1 from pg_timezone_names where name=v.payload->>'zone')
   and not exists(select 1 from monitor_v2.billing_policies where device_id=p_device and scope='combined')
  on conflict(device_id,revision) do nothing;
  insert into monitor_v2.collector_latest(device_id,stream_id,producer_key,seq,source_ms,interval_start_ms,observed_at,effective_at,clock_quality,status,policy_revision,commit_revision,values_json,detail)
  select distinct on(o.stream_id) p_device,o.stream_id,o.producer_key,o.seq,o.source_ms,o.interval_start_ms,o.observed_at,o.effective_at,o.clock_quality,o.status,o.policy_revision,p_commit,
   case o.stream_id when 1 then jsonb_build_object('cpu_pct',o.cpu_pct,'load1',o.load1)
    when 2 then jsonb_build_object('mem_total_kb',o.mem_total_kb,'mem_available_kb',o.mem_available_kb)
    when 3 then jsonb_build_object('rx_bytes_delta',o.rx_bytes_delta::text,'tx_bytes_delta',o.tx_bytes_delta::text)
    when 5 then jsonb_build_object('temp_c',o.temp_c) end,
   b.items->o.detail_offset
  from monitor_v2.observations o left join monitor_v2.observation_blocks b on b.id=o.receipt_key and o.detail_offset is not null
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
 update monitor_v2.device_live set commit_revision=p_commit,state_revision=state_revision+1,
 structure_revision=structure_revision+case when structure_changed then 1 else 0 end,last_receipt_at=p_received,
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

-- Owner-created bounded diagnostic jobs. No executable command or arbitrary
-- path crosses this interface. A request is claimed by the active producer.
create table monitor_v2.diagnostic_requests(
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 id uuid not null,kind text not null check(kind in ('system','ppe','edma','packages')),
 created_at timestamptz not null,expires_at timestamptz not null,
 producer_key bigint,claimed_ms bigint,completed_at timestamptz,result_seq bigint,cancelled_at timestamptz,failed_at timestamptz,failure_reason text check(failure_reason in ('capture_unavailable','capacity_priority')),
 primary key(device_id,id),
 foreign key(device_id,producer_key) references monitor_v2.producers(device_id,id),
 check(expires_at>created_at),
 check((producer_key is null)=(claimed_ms is null)),
 check((completed_at is null)=(result_seq is null)),
 check(cancelled_at is null or (completed_at is null and failed_at is null)),
 check((failed_at is null)=(failure_reason is null)),
 check(failed_at is null or failure_reason='capture_unavailable' or completed_at is null)
);
create index diagnostic_request_open on monitor_v2.diagnostic_requests(device_id,expires_at) where completed_at is null and cancelled_at is null and failed_at is null;
alter table monitor_v2.diagnostic_requests enable row level security;
revoke all on monitor_v2.diagnostic_requests from public,anon,authenticated,service_role;
grant select on monitor_v2.diagnostic_requests to authenticated;
grant select,insert,update,delete on monitor_v2.diagnostic_requests to service_role;
create policy diagnostic_request_owner on monitor_v2.diagnostic_requests for select to authenticated
 using(exists(select 1 from monitor_v2.devices d where d.id=diagnostic_requests.device_id));

create function monitor_v2.request_diagnostic(p_owner uuid,p_device uuid,p_id uuid,p_kind text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz; r monitor_v2.diagnostic_requests%rowtype;
begin
 if p_id is null or p_kind is null or p_kind not in ('system','ppe','edma','packages') then raise exception 'invalid diagnostic request' using errcode='22023';end if;
 perform 1 from monitor_v2.credentials c join monitor_v2.devices d on d.id=c.device_id
 where d.id=p_device and d.owner_id=p_owner and not c.revoked for update of c;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 ts:=clock_timestamp();
 select * into r from monitor_v2.diagnostic_requests where device_id=p_device and id=p_id;
 if found then
  if r.kind<>p_kind then raise exception 'changed diagnostic request' using errcode='22023';end if;
 else
  if exists(select 1 from monitor_v2.diagnostic_requests where device_id=p_device and completed_at is null and cancelled_at is null and failed_at is null and expires_at>ts)
   or (select count(*) from monitor_v2.diagnostic_requests where device_id=p_device and created_at>ts-interval '1 day')>=20
   then raise exception 'diagnostic request quota' using errcode='P0001';end if;
  insert into monitor_v2.diagnostic_requests(device_id,id,kind,created_at,expires_at)
   values(p_device,p_id,p_kind,ts,ts+interval '10 minutes') returning * into r;
 end if;
 return jsonb_build_object('id',r.id,'kind',r.kind,'expires_at',r.expires_at);
end $$;
revoke execute on function monitor_v2.request_diagnostic(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function monitor_v2.request_diagnostic(uuid,uuid,uuid,text) to service_role;

create function monitor_v2.poll_diagnostic(p_token_hash text,p_device uuid,p_boot uuid,p_producer uuid,p_uptime_ms bigint) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz; pk bigint; r monitor_v2.diagnostic_requests%rowtype; c monitor_v2.credentials%rowtype;
begin
 if p_uptime_ms is null or p_uptime_ms not between 0 and 10000000000000 then raise exception 'invalid diagnostic poll' using errcode='22023';end if;
 select * into c from monitor_v2.credentials where device_id=p_device and token_hash=p_token_hash and not revoked for update;
 if not found then raise exception 'invalid credential' using errcode='28000';end if;
 ts:=clock_timestamp();
 select p.id into pk from monitor_v2.device_live l join monitor_v2.producers p on p.id=l.active_producer_key
 where l.device_id=p_device and p.boot_id=p_boot and p.producer_id=p_producer;
 if pk is null then raise exception 'producer not active' using errcode='22023';end if;
 if c.diagnostic_window_start>ts-interval '1 minute' and c.diagnostic_window_count>=10 then raise exception 'diagnostic poll rate limited' using errcode='P0001';end if;
 update monitor_v2.credentials set diagnostic_window_start=case when diagnostic_window_start<=ts-interval '1 minute' then ts else diagnostic_window_start end,
 diagnostic_window_count=case when diagnostic_window_start<=ts-interval '1 minute' then 1 else diagnostic_window_count+1 end where device_id=p_device;

 select * into r from monitor_v2.diagnostic_requests where device_id=p_device and completed_at is null and cancelled_at is null and failed_at is null and expires_at>ts order by created_at limit 1;
 if not found then return jsonb_build_object('request',null);end if;
 if r.producer_key is distinct from pk then
  update monitor_v2.diagnostic_requests set producer_key=pk,claimed_ms=p_uptime_ms where device_id=p_device and id=r.id;
 end if;
 return jsonb_build_object('request',jsonb_build_object('id',r.id,'kind',r.kind,'expires_at',r.expires_at));
end $$;
revoke execute on function monitor_v2.poll_diagnostic(text,uuid,uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function monitor_v2.poll_diagnostic(text,uuid,uuid,uuid,bigint) to service_role;

create function monitor_v2.diagnostic_status(p_device uuid) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'created_at',created_at,'expires_at',expires_at,
 'status',case when failed_at is not null then 'failed' when completed_at is not null then 'completed' when cancelled_at is not null then 'cancelled' when expires_at<=statement_timestamp() then 'expired'
 when producer_key is not null then 'claimed' else 'pending' end,
 'failure_reason',failure_reason,'completed_at',completed_at,'producer_key',producer_key::text,'result_seq',result_seq) order by created_at desc),'[]'::jsonb)
 from (select * from monitor_v2.diagnostic_requests where device_id=p_device order by created_at desc limit 50) r
$$;
revoke execute on function monitor_v2.diagnostic_status(uuid) from public,anon;
grant execute on function monitor_v2.diagnostic_status(uuid) to authenticated,service_role;

-- Cancellation serializes with polling and result ingestion; completed
-- results remain immutable, and a late cancelled capture is rejected.
create function monitor_v2.cancel_diagnostic(p_owner uuid,p_device uuid,p_id uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz;
begin
 perform 1 from monitor_v2.credentials c join monitor_v2.devices d on d.id=c.device_id
 where d.id=p_device and d.owner_id=p_owner for update of c;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 -- Expiry must reflect the time after waiting for the credential lock.
 ts:=clock_timestamp();
 update monitor_v2.diagnostic_requests set cancelled_at=coalesce(cancelled_at,ts)
 where device_id=p_device and id=p_id and completed_at is null and failed_at is null and (cancelled_at is not null or expires_at>ts);
 if not found then raise exception 'diagnostic not cancellable' using errcode='22023';end if;
 return jsonb_build_object('ok',true);
end $$;
revoke execute on function monitor_v2.cancel_diagnostic(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function monitor_v2.cancel_diagnostic(uuid,uuid,uuid) to service_role;
