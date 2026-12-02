
-- V2 owner control plane. No raw credential is persisted.
create table monitor_v2.enrollment_codes(
 owner_id uuid primary key references auth.users(id) on delete cascade,
 token_hash text not null unique check(token_hash~'^[0-9a-f]{64}$'),
 name text not null check(length(name) between 1 and 128),
 expires_at timestamptz not null,
 consumed_device uuid references monitor_v2.devices(id) on delete cascade
);
alter table monitor_v2.enrollment_codes enable row level security;
revoke all on monitor_v2.enrollment_codes from public,anon,authenticated,service_role;
grant select,insert,update,delete on monitor_v2.enrollment_codes to service_role;
create function monitor_v2.issue_enrollment(p_owner uuid,p_hash text,p_name text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare expiry timestamptz;
begin
 if p_owner is null or p_hash is null or p_hash!~'^[0-9a-f]{64}$' or p_name is null or length(btrim(p_name)) not between 1 and 128 then raise exception 'invalid enrollment' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_owner::text,24612));
 expiry:=clock_timestamp()+interval '10 minutes';
 if (select count(*) from monitor_v2.devices where owner_id=p_owner)>=5 then raise exception 'device limit' using errcode='P0001';end if;
 insert into monitor_v2.enrollment_codes(owner_id,token_hash,name,expires_at) values(p_owner,p_hash,btrim(p_name),expiry)
 on conflict(owner_id) do update set token_hash=excluded.token_hash,name=excluded.name,expires_at=excluded.expires_at,consumed_device=null;
 return jsonb_build_object('expires_at',expiry);
end $$;
create function monitor_v2.enroll_device(p_hash text,p_token_hash text,p_device uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare e monitor_v2.enrollment_codes%rowtype; own uuid;
begin
 if p_device is null or p_token_hash is null or p_token_hash!~'^[0-9a-f]{64}$' then raise exception 'invalid enrollment' using errcode='22023';end if;
 select owner_id into own from monitor_v2.enrollment_codes where token_hash=p_hash;
 if not found then raise exception 'invalid credential' using errcode='28000';end if;
 perform pg_advisory_xact_lock(hashtextextended(own::text,24612));
 select * into e from monitor_v2.enrollment_codes where owner_id=own and token_hash=p_hash for update;
 if not found or e.expires_at<=clock_timestamp() then raise exception 'expired enrollment' using errcode='28000';end if;
 if e.consumed_device is not null then
  -- A consumed code can only acknowledge the exact original device and
  -- still-current client-held credential. Never create/restore a device.
  if e.consumed_device<>p_device then raise exception 'invalid credential' using errcode='28000';end if;
  perform 1 from monitor_v2.credentials where device_id=p_device and token_hash=p_token_hash and credential_revision=1 and not revoked for update;
  if not found then raise exception 'invalid credential' using errcode='28000';end if;
  if e.expires_at<=clock_timestamp() then raise exception 'expired enrollment' using errcode='28000';end if;
  return jsonb_build_object('device_id',p_device);
 end if;
 if (select count(*) from monitor_v2.devices where owner_id=own)>=5 then raise exception 'device limit' using errcode='P0001';end if;
 insert into monitor_v2.devices values(p_device,own,e.name);
 insert into monitor_v2.credentials(device_id,token_hash) values(p_device,p_token_hash);
 update monitor_v2.enrollment_codes set consumed_device=p_device where owner_id=own;
 return jsonb_build_object('device_id',p_device);
end $$;
-- A lifetime-exhausted identity can be retired into one explicitly linked
-- successor. Both devices remain distinct accounting scopes. Never reset
-- or delete old producer identities; the old credential cannot reactivate.
create table monitor_v2.device_successors(
 predecessor_id uuid primary key references monitor_v2.devices(id),
 successor_id uuid not null unique references monitor_v2.devices(id),
 predecessor_revision bigint not null check(predecessor_revision>0),
 created_at timestamptz not null,
 check(predecessor_id<>successor_id)
);
alter table monitor_v2.device_successors enable row level security;
revoke all on monitor_v2.device_successors from public,anon,authenticated,service_role;
grant select,insert on monitor_v2.device_successors to service_role;
-- When the owner erases a successor, keep the surviving predecessor
-- irrevocably retired. A marker contains no erased successor identity.
create table monitor_v2.retired_without_successor(
 device_id uuid primary key references monitor_v2.devices(id) on delete cascade
);
alter table monitor_v2.retired_without_successor enable row level security;
revoke all on monitor_v2.retired_without_successor from public,anon,authenticated,service_role;
grant select on monitor_v2.retired_without_successor to service_role;

-- At most one short-lived erase intent per device. This random challenge
-- binds a destructive request to this enrollment generation, even if a
-- client later chooses the same device UUID and credential revision.
create table monitor_v2.device_erase_intents(
 device_id uuid primary key references monitor_v2.devices(id) on delete cascade,
 challenge uuid not null,
 credential_revision bigint not null check(credential_revision>0),
 expires_at timestamptz not null,
 scope text not null default 'device' check(scope in ('device','history')),
 completed_epoch bigint check(completed_epoch is null or (completed_epoch>0 and scope='history'))
);
alter table monitor_v2.device_erase_intents enable row level security;
revoke all on monitor_v2.device_erase_intents from public,anon,authenticated,service_role;
grant select,insert,update on monitor_v2.device_erase_intents to service_role;

create function monitor_v2.prepare_device_erase(p_owner uuid,p_device uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare rev bigint; ch uuid:=gen_random_uuid(); expiry timestamptz;
begin
 if p_owner is null or p_device is null then raise exception 'invalid erase request' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_owner::text,24612));
 select c.credential_revision into rev from monitor_v2.credentials c join monitor_v2.devices d on d.id=c.device_id
 where d.id=p_device and d.owner_id=p_owner for update of c;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 expiry:=clock_timestamp()+interval '5 minutes';
 insert into monitor_v2.device_erase_intents(device_id,challenge,credential_revision,expires_at)
 values(p_device,ch,rev,expiry)
 on conflict(device_id) do update set challenge=excluded.challenge,credential_revision=excluded.credential_revision,expires_at=excluded.expires_at,scope='device',completed_epoch=null;
 return jsonb_build_object('device_id',p_device,'challenge',ch,'revision',rev::text,'expires_at',expiry);
end $$;
revoke execute on function monitor_v2.prepare_device_erase(uuid,uuid) from public,anon,authenticated;
grant execute on function monitor_v2.prepare_device_erase(uuid,uuid) to service_role;

-- Deliberate exception to invoker-only helpers: do not grant direct device
-- or lineage DELETE to any API role. This fixed, service-only function is
-- the sole erase path, checks owner/generation/revision after locking, and
-- has no dynamic SQL or caller-controlled search path.
create function monitor_v2.confirm_device_erase(p_owner uuid,p_device uuid,p_challenge uuid,p_expected bigint) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare rev bigint; intent monitor_v2.device_erase_intents%rowtype;
begin
 if p_owner is null or p_device is null or p_challenge is null or p_expected is null or p_expected<1
 then raise exception 'invalid erase request' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_owner::text,24612));
 select c.credential_revision into rev from monitor_v2.credentials c join monitor_v2.devices d on d.id=c.device_id
 where d.id=p_device and d.owner_id=p_owner for update of c;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 select * into intent from monitor_v2.device_erase_intents where device_id=p_device;
 if not found or intent.scope<>'device' or intent.challenge<>p_challenge or intent.credential_revision<>p_expected or rev<>p_expected or intent.expires_at<=clock_timestamp()
 then raise exception 'erase confirmation changed or expired' using errcode='40001';end if;
 -- No other owner's device may be affected even if a malformed lineage
 -- was installed outside the supported owner APIs.
 if exists(select 1 from monitor_v2.device_successors s join monitor_v2.devices d
   on d.id=case when s.predecessor_id=p_device then s.successor_id else s.predecessor_id end
   where (s.predecessor_id=p_device or s.successor_id=p_device) and d.owner_id<>p_owner)
 then raise exception 'invalid cross-owner lineage' using errcode='42501';end if;
 insert into monitor_v2.retired_without_successor(device_id)
 select predecessor_id from monitor_v2.device_successors where successor_id=p_device
 on conflict do nothing;
 delete from monitor_v2.device_successors where predecessor_id=p_device or successor_id=p_device;
 -- The selected device's dependent rows are removed atomically by FK
 -- cascades, including the intent. Existing credentials and linked
 -- devices are not rotated or erased. No V2 object store is configured.
 delete from monitor_v2.devices where id=p_device and owner_id=p_owner;
 if not found then raise exception 'device erase not confirmed' using errcode='40001';end if;
 return jsonb_build_object('ok',true,'device_id',p_device);
end $$;
revoke execute on function monitor_v2.confirm_device_erase(uuid,uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function monitor_v2.confirm_device_erase(uuid,uuid,uuid,bigint) to service_role;

-- Separate telemetry-only lifecycle; preserve the authoritative billing
-- ledger, receipt and admission fences, identity and operational alerts.
create function monitor_v2.prepare_history_erase(p_owner uuid,p_device uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare rev bigint; ch uuid:=gen_random_uuid(); expiry timestamptz;
begin
 if p_owner is null or p_device is null then raise exception 'invalid erase request' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_owner::text,24612));
 select c.credential_revision into rev from monitor_v2.credentials c join monitor_v2.devices d on d.id=c.device_id
 where d.id=p_device and d.owner_id=p_owner for update of c;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 if not exists(select 1 from monitor_v2.device_live where device_id=p_device) then
  raise exception 'no registered history' using errcode='22023';end if;
 expiry:=clock_timestamp()+interval '5 minutes';
 insert into monitor_v2.device_erase_intents(device_id,challenge,credential_revision,expires_at,scope)
 values(p_device,ch,rev,expiry,'history')
 on conflict(device_id) do update set challenge=excluded.challenge,credential_revision=excluded.credential_revision,
 expires_at=excluded.expires_at,scope='history',completed_epoch=null;
 return jsonb_build_object('device_id',p_device,'scope','history','challenge',ch,'revision',rev::text,'expires_at',expiry);
end $$;

create function monitor_v2.confirm_history_erase(p_owner uuid,p_device uuid,p_challenge uuid,p_expected bigint) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare rev bigint; intent monitor_v2.device_erase_intents%rowtype; epoch bigint;
begin
 if p_owner is null or p_device is null or p_challenge is null or p_expected is null or p_expected<1
 then raise exception 'invalid erase request' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_owner::text,24612));
 select c.credential_revision into rev from monitor_v2.credentials c join monitor_v2.devices d on d.id=c.device_id
 where d.id=p_device and d.owner_id=p_owner for update of c;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 select * into intent from monitor_v2.device_erase_intents where device_id=p_device;
 if not found or intent.scope<>'history' or intent.challenge<>p_challenge or intent.credential_revision<>p_expected or rev<>p_expected
 then raise exception 'erase confirmation changed or expired' using errcode='40001';end if;
 -- A lost commit response can be retried even after the expiry, but a
 -- completed confirmation must never erase observations arriving later.
 if intent.completed_epoch is not null then
  return jsonb_build_object('ok',true,'device_id',p_device,'scope','history','retention_epoch',intent.completed_epoch::text);
 end if;
 if intent.expires_at<=clock_timestamp() then raise exception 'erase confirmation changed or expired' using errcode='40001';end if;
 -- Bound the atomic maintenance transaction even if a legacy import or
 -- anomalous retained population exceeds the normal admission envelope.
 if (select count(*) from (select 1 from monitor_v2.observations o join monitor_v2.producers p on p.id=o.producer_key where p.device_id=p_device limit 500001) s)>500000
 or (select count(*) from (select 1 from monitor_v2.observation_blocks b join monitor_v2.receipts r using(id) where r.device_id=p_device limit 100001) s)>100000
 or (select count(*) from (select 1 from monitor_v2.metric_rollups where device_id=p_device limit 50001) s)>50000
 or (select count(*) from (select 1 from monitor_v2.structural_versions where device_id=p_device limit 20001) s)>20000
 or (select count(*) from (select 1 from monitor_v2.diagnostic_requests where device_id=p_device limit 20001) s)>20000
 then raise exception 'history erase exceeds atomic safety limit' using errcode='22023';end if;
 -- Advance floors before deleting anything. Latest pointers can survive
 -- raw retention, so include their identities too. Never lower old floors.
 insert into monitor_v2.stream_watermarks(producer_key,stream_id,pruned_seq)
 select producer_key,stream_id,max(seq) from (
  select o.producer_key,o.stream_id,o.seq from monitor_v2.observations o join monitor_v2.producers p on p.id=o.producer_key where p.device_id=p_device
  union all select producer_key,stream_id,seq from monitor_v2.collector_latest where device_id=p_device
  union all select producer_key,monitor_v2.stream_code('structural'),seq from monitor_v2.structural_latest where device_id=p_device
 ) s group by 1,2
 on conflict(producer_key,stream_id) do update set pruned_seq=greatest(stream_watermarks.pruned_seq,excluded.pruned_seq);
 delete from monitor_v2.collector_latest where device_id=p_device;
 delete from monitor_v2.structural_latest where device_id=p_device;
 delete from monitor_v2.diagnostic_requests where device_id=p_device;
 delete from monitor_v2.metric_rollups where device_id=p_device;
 delete from monitor_v2.observations o using monitor_v2.producers p where o.producer_key=p.id and p.device_id=p_device;
 delete from monitor_v2.observation_blocks b using monitor_v2.receipts r where b.id=r.id and r.device_id=p_device;
 delete from monitor_v2.structural_versions where device_id=p_device;
 update monitor_v2.device_live set summary='{}'::jsonb,state_revision=state_revision+1,
 structure_revision=structure_revision+1,retention_epoch=retention_epoch+1,rollup_epoch=rollup_epoch+1
 where device_id=p_device returning retention_epoch into epoch;
 if not found then raise exception 'no registered history' using errcode='22023';end if;
 update monitor_v2.device_erase_intents set completed_epoch=epoch where device_id=p_device;
 return jsonb_build_object('ok',true,'device_id',p_device,'scope','history','retention_epoch',epoch::text);
end $$;
revoke execute on function monitor_v2.prepare_history_erase(uuid,uuid),monitor_v2.confirm_history_erase(uuid,uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function monitor_v2.prepare_history_erase(uuid,uuid),monitor_v2.confirm_history_erase(uuid,uuid,uuid,bigint) to service_role;



create function monitor_v2.change_credential(p_owner uuid,p_device uuid,p_new_hash text default null) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
begin
 if p_new_hash is not null and p_new_hash!~'^[0-9a-f]{64}$' then raise exception 'invalid credential hash' using errcode='22023';end if;
 if not exists(select 1 from monitor_v2.devices where id=p_device and owner_id=p_owner) then raise exception 'device not owned' using errcode='42501';end if;
 update monitor_v2.credentials set token_hash=coalesce(p_new_hash,token_hash),revoked=(p_new_hash is null),credential_revision=credential_revision+1 where device_id=p_device;
 if not found then raise exception 'credential not found' using errcode='22023';end if;
 if p_new_hash is not null and (exists(select 1 from monitor_v2.device_successors where predecessor_id=p_device)
 or exists(select 1 from monitor_v2.retired_without_successor where device_id=p_device)) then
  raise exception 'retired device cannot reactivate' using errcode='22023';end if;
 -- A challenge belongs to the authorization epoch that issued it.
 delete from monitor_v2.registration_challenges where device_id=p_device;
 if p_new_hash is null then
  delete from monitor_v2.notification_outbox where device_id=p_device;
  delete from monitor_v2.notification_enabled where device_id=p_device;
  update monitor_v2.alert_incidents set resolved_at=statement_timestamp() where device_id=p_device and resolved_at is null;
  update monitor_v2.alert_rules set producer_key=null,last_ms=null,breach_ms=null where device_id=p_device;
  update monitor_v2.diagnostic_requests set cancelled_at=statement_timestamp()
   where device_id=p_device and completed_at is null and cancelled_at is null and failed_at is null and expires_at>statement_timestamp();
 end if;
 return jsonb_build_object('ok',true);
end $$;
-- Owner control exposes only the revision and revoked flag, never a hash.
create function monitor_v2.credential_status(p_owner uuid,p_device uuid) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare result jsonb;
begin
 select jsonb_build_object('revision',c.credential_revision::text,'revoked',c.revoked) into result
 from monitor_v2.credentials c join monitor_v2.devices d on d.id=c.device_id
 where d.id=p_device and d.owner_id=p_owner;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 return result;
end $$;
-- Owner-only capacity snapshot; no credential, hash, boot or producer
-- identifiers returned. Counts are advisory, not a reservation.
create function monitor_v2.registration_status(p_owner uuid,p_device uuid) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare c monitor_v2.credentials%rowtype; h monitor_v2.storage_health%rowtype; n bigint; ts timestamptz:=statement_timestamp();
begin
 select cr.* into c from monitor_v2.credentials cr join monitor_v2.devices d on d.id=cr.device_id
 where d.id=p_device and d.owner_id=p_owner;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 select count(*) into n from monitor_v2.producers where device_id=p_device;
 select * into h from monitor_v2.storage_health where singleton;
 return jsonb_build_object('daily_used',case when c.registration_day=(ts at time zone 'UTC')::date then c.registration_count else 0 end,
  'daily_limit',64,'lifetime_used',n,'lifetime_limit',32768,
  'next_day_at',date_trunc('day',ts,'UTC')+interval '24 hours',
  'storage_status',case when h.allocated_bytes is null or h.measured_at<ts-interval '15 minutes' then 'unavailable'
   when h.allocated_bytes>=335544320 then 'hard_limit' else 'available' end,
  'revoked',c.revoked,
  'predecessor_id',(select predecessor_id from monitor_v2.device_successors where successor_id=p_device),
  'successor_id',(select successor_id from monitor_v2.device_successors where predecessor_id=p_device))
  || case when exists(select 1 from monitor_v2.retired_without_successor where device_id=p_device)
     then jsonb_build_object('permanently_retired',true) else '{}'::jsonb end;
end $$;
revoke execute on function monitor_v2.registration_status(uuid,uuid) from public,anon,authenticated;
grant execute on function monitor_v2.registration_status(uuid,uuid) to service_role;
-- Client prepares the replacement before requesting mutation. CAS prevents
-- an ambiguous retry from undoing a later rotation or revocation.
create function monitor_v2.change_credential_cas(p_owner uuid,p_device uuid,p_expected bigint,p_new_hash text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare c monitor_v2.credentials%rowtype;
begin
 if p_expected is null or p_expected not between 1 and 9223372036854775806 or
    (p_new_hash is not null and p_new_hash!~'^[0-9a-f]{64}$') then
  raise exception 'invalid credential change' using errcode='22023';
 end if;
 if not exists(select 1 from monitor_v2.devices where id=p_device and owner_id=p_owner) then raise exception 'device not owned' using errcode='42501';end if;
 select * into c from monitor_v2.credentials where device_id=p_device for update;
 if not found then raise exception 'credential not found' using errcode='22023';end if;
 if c.credential_revision=p_expected+1 and
    ((p_new_hash is null and c.revoked) or (p_new_hash=c.token_hash and not c.revoked)) then
  return jsonb_build_object('ok',true,'revision',c.credential_revision::text);
 end if;
 if c.credential_revision<>p_expected then raise exception 'credential revision changed' using errcode='40001';end if;
 -- Do not permit reuse of the currently installed credential.
 if p_new_hash=c.token_hash then raise exception 'replacement must differ' using errcode='22023';end if;
 perform monitor_v2.change_credential(p_owner,p_device,p_new_hash);
 return jsonb_build_object('ok',true,'revision',(p_expected+1)::text);
end $$;
revoke execute on function monitor_v2.credential_status(uuid,uuid),monitor_v2.change_credential_cas(uuid,uuid,bigint,text) from public,anon,authenticated;
grant execute on function monitor_v2.credential_status(uuid,uuid),monitor_v2.change_credential_cas(uuid,uuid,bigint,text) to service_role;
create function monitor_v2.check_credential(p_hash text,p_device uuid) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
begin
 if not exists(select 1 from monitor_v2.credentials where device_id=p_device and token_hash=p_hash and not revoked) then raise exception 'invalid credential' using errcode='28000';end if;
 return jsonb_build_object('ok',true,'protocol_version',2);
end $$;
revoke execute on function monitor_v2.check_credential(text,uuid) from public,anon,authenticated;
grant execute on function monitor_v2.check_credential(text,uuid) to service_role;
revoke execute on function monitor_v2.issue_enrollment(uuid,text,text),monitor_v2.enroll_device(text,text,uuid),monitor_v2.change_credential(uuid,uuid,text) from public,anon,authenticated;
grant execute on function monitor_v2.issue_enrollment(uuid,text,text),monitor_v2.enroll_device(text,text,uuid),monitor_v2.change_credential(uuid,uuid,text) to service_role;

-- Threshold state uses monotonic observation time, not receipt time.
-- One rule per metric, with explicit hysteresis and maximum coverage gap.
create table monitor_v2.alert_rules(
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 metric text not null check(metric in ('cpu','memory','temperature')),
 enabled boolean not null,threshold double precision not null check(threshold between 0 and 200),
 hysteresis double precision not null check(hysteresis between 0 and 50),
 duration_s integer not null check(duration_s between 0 and 3600),
 max_gap_s integer not null check(max_gap_s between 10 and 600),
 producer_key bigint, last_ms bigint, breach_ms bigint,
 primary key(device_id,metric),
 check(metric='temperature' or threshold<=100),check(hysteresis<=threshold)
);
create table monitor_v2.alert_incidents(
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 id uuid not null default gen_random_uuid(),metric text not null check(metric in ('cpu','memory','temperature','offline','cloud_gap')),
 opened_at timestamptz not null,resolved_at timestamptz,acknowledged_at timestamptz,
 value double precision,primary key(device_id,id)
);
create unique index alert_one_open on monitor_v2.alert_incidents(device_id,metric) where resolved_at is null;
create index alert_history on monitor_v2.alert_incidents(device_id,opened_at desc);
alter table monitor_v2.alert_rules enable row level security;
alter table monitor_v2.alert_incidents enable row level security;
revoke all on monitor_v2.alert_rules,monitor_v2.alert_incidents from public,anon,authenticated,service_role;
grant select(device_id,metric,enabled,threshold,hysteresis,duration_s,max_gap_s) on monitor_v2.alert_rules to authenticated;
grant select on monitor_v2.alert_incidents to authenticated;
grant select,insert,update,delete on monitor_v2.alert_rules,monitor_v2.alert_incidents to service_role;
create policy alert_rules_owner on monitor_v2.alert_rules for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=alert_rules.device_id));
create policy alert_incidents_owner on monitor_v2.alert_incidents for select to authenticated using(exists(select 1 from monitor_v2.devices d where d.id=alert_incidents.device_id));

-- V2 notifications are opt-in. Provider configuration/delivery is separate.
-- Event identity is the incident plus its transition; no copied message,
-- token or destination is persisted. Lease UUID fences stale completions.
create table monitor_v2.notification_enabled(
 device_id uuid primary key references monitor_v2.devices(id) on delete cascade,
 suppressed_count bigint not null default 0 check(suppressed_count>=0)
);
create table monitor_v2.notification_outbox(
 device_id uuid not null,incident_id uuid not null,event text not null check(event in ('opened','resolved')),
 created_at timestamptz not null,available_at timestamptz not null,
 attempts integer not null default 0 check(attempts between 0 and 5),
 lease_id uuid,lease_until timestamptz,delivered_at timestamptz,failed_at timestamptz,
 primary key(device_id,incident_id,event),
 foreign key(device_id,incident_id) references monitor_v2.alert_incidents(device_id,id) on delete cascade,
 check((lease_id is null)=(lease_until is null)),
 check(delivered_at is null or failed_at is null),
 check((delivered_at is null and failed_at is null) or lease_id is null)
);
create index notification_ready on monitor_v2.notification_outbox(device_id,available_at,created_at) where delivered_at is null and failed_at is null;
alter table monitor_v2.notification_enabled enable row level security;
alter table monitor_v2.notification_outbox enable row level security;
revoke all on monitor_v2.notification_enabled,monitor_v2.notification_outbox from public,anon,authenticated,service_role;
grant select,insert,update,delete on monitor_v2.notification_enabled to service_role;
grant select,insert,update,delete on monitor_v2.notification_outbox to service_role;
create function monitor_v2.set_notification_enabled(p_owner uuid,p_device uuid,p_enabled boolean) returns void
language plpgsql security invoker set search_path=pg_catalog as $$
begin
 if p_enabled is null then raise exception 'invalid notification setting' using errcode='22023';end if;
 if not exists(select 1 from monitor_v2.devices where id=p_device and owner_id=p_owner) then raise exception 'device not owned' using errcode='42501';end if;
 perform 1 from monitor_v2.credentials where device_id=p_device and (not p_enabled or not revoked) for update;
 if not found then raise exception 'credential not found or revoked' using errcode='22023';end if;
 if p_enabled then
  insert into monitor_v2.notification_enabled(device_id) values(p_device) on conflict do nothing;
 else
  delete from monitor_v2.notification_enabled where device_id=p_device;
  delete from monitor_v2.notification_outbox where device_id=p_device;
 end if;
end $$;
-- Bounded owner status. No destination, token, lease UUID or message
-- body is exposed; suppression is exact decimal text for the current opt-in.
create function monitor_v2.notification_status(p_owner uuid,p_device uuid) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare opted boolean; is_revoked boolean; suppressed text; counts jsonb; ts timestamptz:=statement_timestamp();
begin
 select e.device_id is not null,c.revoked,coalesce(e.suppressed_count,0)::text
 into opted,is_revoked,suppressed
 from monitor_v2.devices d join monitor_v2.credentials c on c.device_id=d.id
 left join monitor_v2.notification_enabled e on e.device_id=d.id
 where d.id=p_device and d.owner_id=p_owner;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 with states as (
  select case
   when delivered_at is not null then 'accepted'
   when failed_at is not null or created_at<ts-interval '2 days'
    or (attempts>=5 and coalesce(lease_until<=ts,true)) then 'unconfirmed'
   when lease_until>ts then 'leased'
   else 'pending' end state
  from monitor_v2.notification_outbox where device_id=p_device
 )
 select jsonb_build_object('retained',count(*),
  'pending',count(*) filter(where state='pending'),
  'leased',count(*) filter(where state='leased'),
  'provider_accepted',count(*) filter(where state='accepted'),
  'failed_or_unconfirmed',count(*) filter(where state='unconfirmed')) into counts from states;
 return counts||jsonb_build_object('device_id',p_device,'enabled',opted,'revoked',is_revoked,
  'suppressed_count',suppressed,'observed_at',ts,'retained_limit',256);
end $$;
revoke execute on function monitor_v2.notification_status(uuid,uuid) from public,anon,authenticated;
grant execute on function monitor_v2.notification_status(uuid,uuid) to service_role;

create function monitor_v2.queue_notification() returns trigger
language plpgsql security invoker set search_path=pg_catalog as $$
declare event_name text; at_time timestamptz;
begin
 -- Serialize admission per enabled device, including concurrent incidents.
 perform 1 from monitor_v2.notification_enabled e join monitor_v2.credentials c using(device_id)
 where e.device_id=new.device_id and not c.revoked for update of e;
 if not found then return new;end if;
 if tg_op='INSERT' then event_name:='opened';at_time:=new.opened_at;
 elsif old.resolved_at is null and new.resolved_at is not null then event_name:='resolved';at_time:=new.resolved_at;
 else return new;end if;
 -- Do not send orphan resolutions for incidents opened before opt-in,
 -- after opening expiry, or after an opening was suppressed at capacity.
 if event_name='resolved' and not exists(select 1 from monitor_v2.notification_outbox
  where device_id=new.device_id and incident_id=new.id and event='opened') then
  update monitor_v2.notification_enabled set suppressed_count=least(suppressed_count,9223372036854775806)+1 where device_id=new.device_id;
  return new;
 end if;
 if (select count(*) from monitor_v2.notification_outbox where device_id=new.device_id)>=256 then
  update monitor_v2.notification_enabled set suppressed_count=least(suppressed_count,9223372036854775806)+1 where device_id=new.device_id;
  return new;
 end if;
 insert into monitor_v2.notification_outbox(device_id,incident_id,event,created_at,available_at)
 values(new.device_id,new.id,event_name,at_time,at_time) on conflict do nothing;
 return new;
end $$;
create trigger alert_notification after insert or update of resolved_at on monitor_v2.alert_incidents for each row execute function monitor_v2.queue_notification();
create function monitor_v2.claim_notifications(p_owner uuid,p_limit integer default 5) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz:=statement_timestamp(); result jsonb;
begin
 if p_owner is null or p_limit is null or p_limit not between 1 and 10 then raise exception 'invalid notification claim' using errcode='22023';end if;
 with chosen as (
  select n.device_id,n.incident_id,n.event from monitor_v2.notification_outbox n
  join monitor_v2.devices d on d.id=n.device_id
  join monitor_v2.notification_enabled e on e.device_id=n.device_id
  join monitor_v2.credentials c on c.device_id=n.device_id
  where d.owner_id=p_owner and not c.revoked and n.created_at>=ts-interval '2 days'
    and n.delivered_at is null and n.failed_at is null and n.attempts<5 and n.available_at<=ts
    and (n.lease_until is null or n.lease_until<=ts)
    -- Resolution waits until its opening is terminal. A failed opening
    -- may have reached the provider; the resolution still carries context.
    and (n.event='opened' or not exists(select 1 from monitor_v2.notification_outbox o
      where o.device_id=n.device_id and o.incident_id=n.incident_id and o.event='opened'
        and o.delivered_at is null and o.failed_at is null))
  order by n.created_at,n.device_id,n.incident_id,n.event
  limit p_limit for update of n skip locked
 ), leased as (
  update monitor_v2.notification_outbox n set lease_id=gen_random_uuid(),lease_until=ts+interval '2 minutes',attempts=n.attempts+1
  from chosen x where (n.device_id,n.incident_id,n.event)=(x.device_id,x.incident_id,x.event) returning n.*
 )
 select coalesce(jsonb_agg(jsonb_build_object('device_id',n.device_id,'incident_id',n.incident_id,'event',n.event,'lease_id',n.lease_id,'attempts',n.attempts,'metric',a.metric,'value',a.value,'created_at',n.created_at) order by n.created_at,n.device_id,n.incident_id,n.event),'[]'::jsonb) into result
 from leased n join monitor_v2.alert_incidents a on (a.device_id,a.id)=(n.device_id,n.incident_id);
 return result;
end $$;
-- Pre-send check uses the same credential serialization as disable/revoke.
-- No SQL transaction is held across external I/O. Revocation after this
-- check cannot recall a request already in flight.
create function monitor_v2.authorize_notification(p_owner uuid,p_device uuid,p_incident uuid,p_event text,p_lease uuid) returns boolean
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz;
begin
 perform 1 from monitor_v2.credentials c join monitor_v2.devices d on d.id=c.device_id
 where c.device_id=p_device and d.owner_id=p_owner and not c.revoked for share of c;
 if not found then return false;end if;
 ts:=clock_timestamp();
 return exists(select 1 from monitor_v2.notification_outbox n
  join monitor_v2.notification_enabled e using(device_id)
  where n.device_id=p_device and n.incident_id=p_incident and n.event=p_event
   and n.lease_id=p_lease and n.delivered_at is null and n.failed_at is null
   and n.lease_until>ts+interval '10 seconds' and n.created_at>=ts-interval '2 days'+interval '10 seconds');
end $$;
revoke execute on function monitor_v2.authorize_notification(uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function monitor_v2.authorize_notification(uuid,uuid,uuid,text,uuid) to service_role;

create function monitor_v2.finish_notification(p_device uuid,p_incident uuid,p_event text,p_lease uuid,p_ok boolean) returns boolean
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz; expiry timestamptz; created timestamptz;
begin
 if p_lease is null or p_ok is null then raise exception 'invalid notification outcome' using errcode='22023';end if;
 select lease_until,created_at into expiry,created from monitor_v2.notification_outbox
 where device_id=p_device and incident_id=p_incident and event=p_event and lease_id=p_lease
   and delivered_at is null and failed_at is null for update;
 if not found then return false;end if;
 -- A completion waiting on a row lock must not use its earlier statement
 -- timestamp to revive an expired lease.
 ts:=clock_timestamp();
 if expiry<=ts or created<ts-interval '2 days' then return false;end if;
 update monitor_v2.notification_outbox set
  delivered_at=case when p_ok then ts else null end,
  failed_at=case when not p_ok and attempts>=5 then ts else null end,
  available_at=case when p_ok then available_at else ts+make_interval(secs=>30*(1<<(attempts-1))) end,
  lease_id=null,lease_until=null
 where device_id=p_device and incident_id=p_incident and event=p_event and lease_id=p_lease;
 return found;
end $$;
create function monitor_v2.reclaim_notifications(p_device uuid,p_now timestamptz) returns void
language plpgsql security invoker set search_path=pg_catalog as $$
begin
 -- A final expired lease consumes its final attempt. Keep the terminal
 -- outcome briefly, then delete without touching the alert incident.
 update monitor_v2.notification_outbox set failed_at=p_now,lease_id=null,lease_until=null
 where device_id=p_device and delivered_at is null and failed_at is null and attempts=5 and lease_until<=p_now;
 delete from monitor_v2.notification_outbox n using (
  select incident_id,event from monitor_v2.notification_outbox where device_id=p_device and
  (created_at<p_now-interval '2 days' or delivered_at<p_now-interval '1 day' or failed_at<p_now-interval '1 day')
  order by created_at limit 500
 ) x where n.device_id=p_device and (n.incident_id,n.event)=(x.incident_id,x.event);
end $$;
revoke execute on function monitor_v2.set_notification_enabled(uuid,uuid,boolean),monitor_v2.queue_notification(),monitor_v2.claim_notifications(uuid,integer),monitor_v2.finish_notification(uuid,uuid,text,uuid,boolean),monitor_v2.reclaim_notifications(uuid,timestamptz) from public,anon,authenticated;
grant execute on function monitor_v2.set_notification_enabled(uuid,uuid,boolean),monitor_v2.queue_notification(),monitor_v2.claim_notifications(uuid,integer),monitor_v2.finish_notification(uuid,uuid,text,uuid,boolean),monitor_v2.reclaim_notifications(uuid,timestamptz) to service_role;

create function monitor_v2.set_alert_rule(p_owner uuid,p_device uuid,p_metric text,p_enabled boolean,p_threshold double precision,p_hysteresis double precision,p_duration integer,p_gap integer) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
begin
 if not exists(select 1 from monitor_v2.devices where id=p_device and owner_id=p_owner) then raise exception 'device not owned' using errcode='42501';end if;
 perform 1 from monitor_v2.credentials where device_id=p_device for update;
 if exists(select 1 from monitor_v2.alert_rules where device_id=p_device and metric=p_metric and
 (enabled,threshold,hysteresis,duration_s,max_gap_s)=(p_enabled,p_threshold,p_hysteresis,p_duration,p_gap)) then return jsonb_build_object('ok',true);end if;
 insert into monitor_v2.alert_rules(device_id,metric,enabled,threshold,hysteresis,duration_s,max_gap_s)
 values(p_device,p_metric,p_enabled,p_threshold,p_hysteresis,p_duration,p_gap)
 on conflict(device_id,metric) do update set enabled=excluded.enabled,threshold=excluded.threshold,hysteresis=excluded.hysteresis,duration_s=excluded.duration_s,max_gap_s=excluded.max_gap_s,producer_key=null,last_ms=null,breach_ms=null;
 update monitor_v2.alert_incidents set resolved_at=statement_timestamp() where device_id=p_device and metric=p_metric and resolved_at is null;
 return jsonb_build_object('ok',true);
end $$;
create function monitor_v2.create_successor(p_owner uuid,p_device uuid,p_expected bigint,p_successor uuid,p_hash text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare c monitor_v2.credentials%rowtype; link monitor_v2.device_successors%rowtype;
 name text; ts timestamptz; allocated bigint; measured timestamptz;
begin
 if p_owner is null or p_device is null or p_successor is null or p_successor=p_device
    or p_expected is null or p_expected not between 1 and 9223372036854775806
    or p_hash is null or p_hash!~'^[0-9a-f]{64}$' then
  raise exception 'invalid successor' using errcode='22023';end if;
 -- Match enrollment's owner lock before acquiring the device credential.
 perform pg_advisory_xact_lock(hashtextextended(p_owner::text,24612));
 select d.name into name from monitor_v2.devices d where d.id=p_device and d.owner_id=p_owner;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 select * into c from monitor_v2.credentials where device_id=p_device for update;
 if not found then raise exception 'credential not found' using errcode='22023';end if;
 select * into link from monitor_v2.device_successors where predecessor_id=p_device;
 if found then
  if link.successor_id=p_successor and link.predecessor_revision=p_expected and c.revoked then
   perform 1 from monitor_v2.credentials where device_id=p_successor and token_hash=p_hash and credential_revision=1 and not revoked for update;
   if found then return jsonb_build_object('ok',true,'predecessor_id',p_device,'successor_id',p_successor);end if;
  end if;
  raise exception 'device already has successor' using errcode='40001';
 end if;
 if exists(select 1 from monitor_v2.retired_without_successor where device_id=p_device)
 then raise exception 'retired device cannot reactivate' using errcode='22023';end if;
 if c.credential_revision<>p_expected then raise exception 'credential revision changed' using errcode='40001';end if;
 if not exists(select 1 from monitor_v2.producers where device_id=p_device order by boot_id,producer_id offset 32767 limit 1) then
  raise exception 'registration lifetime ceiling not reached' using errcode='22023';end if;
 if (select count(*) from monitor_v2.devices where owner_id=p_owner)>=5 then raise exception 'device limit' using errcode='P0001';end if;
 ts:=clock_timestamp();
 select allocated_bytes,measured_at into allocated,measured from monitor_v2.storage_health where singleton;
 if allocated is null or measured<ts-interval '15 minutes' then
  raise exception 'registration storage budget unavailable' using errcode='P0001';end if;
 if allocated>=335544320 then raise exception 'registration storage budget hard limit' using errcode='P0001';end if;
 -- Atomic retirement, fresh credential and disjoint ledger. The old
 -- history is never copied, renumbered or combined with the successor.
 perform monitor_v2.change_credential(p_owner,p_device,null);
 insert into monitor_v2.devices values(p_successor,p_owner,left(name,116)||' (successor)');
 insert into monitor_v2.credentials(device_id,token_hash) values(p_successor,p_hash);
 insert into monitor_v2.device_successors values(p_device,p_successor,p_expected,ts);
 -- Copy current explicit calendars only; never copy predecessor ledgers.
 insert into monitor_v2.traffic_scope_catalog(device_id,scope,first_received_at)
 select p_successor,sc.scope,ts from monitor_v2.traffic_scope_catalog sc
 where sc.device_id=p_device and exists(select 1 from monitor_v2.billing_policies b where b.device_id=p_device and b.scope=sc.scope);
 insert into monitor_v2.billing_policies(device_id,revision,start_day,timezone,effective_at,quota_gb,scope)
 select p_successor,row_number() over(order by scope),start_day,timezone,ts,quota_gb,scope
 from (select distinct on(scope) scope,start_day,timezone,quota_gb
       from monitor_v2.billing_policies where device_id=p_device order by scope,revision desc) latest;
 -- Copy rule settings only. No inherited incidents, leases, or notification
 -- opt-in; alert evaluation starts at the new producer's first sample.
 insert into monitor_v2.alert_rules(device_id,metric,enabled,threshold,hysteresis,duration_s,max_gap_s)
 select p_successor,metric,enabled,threshold,hysteresis,duration_s,max_gap_s
 from monitor_v2.alert_rules where device_id=p_device;
 return jsonb_build_object('ok',true,'predecessor_id',p_device,'successor_id',p_successor);
end $$;
revoke execute on function monitor_v2.create_successor(uuid,uuid,bigint,uuid,text) from public,anon,authenticated;
grant execute on function monitor_v2.create_successor(uuid,uuid,bigint,uuid,text) to service_role;

create function monitor_v2.ack_alert(p_owner uuid,p_device uuid,p_id uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
begin
 if not exists(select 1 from monitor_v2.devices where id=p_device and owner_id=p_owner) then raise exception 'device not owned' using errcode='42501';end if;
 update monitor_v2.alert_incidents set acknowledged_at=coalesce(acknowledged_at,statement_timestamp()) where device_id=p_device and id=p_id;
 if not found then raise exception 'alert not found' using errcode='22023';end if;
 return jsonb_build_object('ok',true);
end $$;
create function monitor_v2.evaluate_alerts(p_device uuid,p_producer bigint,p_receipt bigint,p_now timestamptz) returns void
language plpgsql security invoker set search_path=pg_catalog as $$
declare r monitor_v2.alert_rules%rowtype; o record; val double precision;
begin
 if not exists(select 1 from monitor_v2.device_live where device_id=p_device and active_producer_key=p_producer) then return;end if;
 update monitor_v2.alert_incidents set resolved_at=p_now where device_id=p_device and metric='offline' and resolved_at is null;
 for r in select * from monitor_v2.alert_rules where device_id=p_device and enabled loop
  if r.producer_key is distinct from p_producer then r.last_ms:=null;r.breach_ms:=null;end if;
  for o in select source_ms,effective_at,status,cpu_pct,mem_total_kb,mem_available_kb,temp_c
   from monitor_v2.observations where receipt_key=p_receipt and stream_id=monitor_v2.stream_code(r.metric)
   order by source_ms,seq loop
   if r.last_ms is not null and o.source_ms<=r.last_ms then continue;end if;
   -- Stale backlog must not create or resolve a current incident.
   if o.effective_at<p_now-interval '5 minutes' or o.effective_at>p_now+interval '5 seconds' then continue;end if;
   if r.last_ms is null or o.source_ms-r.last_ms>r.max_gap_s*1000 then r.breach_ms:=null;end if;
   r.last_ms:=o.source_ms;
   val:=case r.metric when 'cpu' then o.cpu_pct when 'memory' then 100*(1-o.mem_available_kb::float8/nullif(o.mem_total_kb,0)) when 'temperature' then o.temp_c end;
   if o.status not in (1,2) or val is null then r.breach_ms:=null;continue;end if;
   if val>=r.threshold then
    r.breach_ms:=coalesce(r.breach_ms,o.source_ms);
    if o.source_ms-r.breach_ms>=r.duration_s*1000 then
     insert into monitor_v2.alert_incidents(device_id,metric,opened_at,value) values(p_device,r.metric,p_now,val)
      on conflict(device_id,metric) where resolved_at is null do nothing;
    end if;
   else
    r.breach_ms:=null;
    if val<r.threshold-r.hysteresis then update monitor_v2.alert_incidents set resolved_at=p_now where device_id=p_device and metric=r.metric and resolved_at is null;end if;
   end if;
  end loop;
  update monitor_v2.alert_rules set producer_key=p_producer,last_ms=r.last_ms,breach_ms=r.breach_ms where device_id=p_device and metric=r.metric;
 end loop;
end $$;
create function monitor_v2.maintain_alerts(p_device uuid,p_now timestamptz) returns void
language plpgsql security invoker set search_path=pg_catalog as $$
begin
 perform monitor_v2.reclaim_notifications(p_device,p_now);
 if exists(select 1 from monitor_v2.device_live l join monitor_v2.credentials c using(device_id)
  where l.device_id=p_device and not c.revoked and coalesce(l.last_active_receipt_at,l.registered_at)<p_now-interval '3 minutes') then
  insert into monitor_v2.alert_incidents(device_id,metric,opened_at) values(p_device,'offline',p_now)
   on conflict(device_id,metric) where resolved_at is null do nothing;
 end if;
 delete from monitor_v2.alert_incidents a using (
  select id from monitor_v2.alert_incidents where device_id=p_device and resolved_at is not null
   and (resolved_at<p_now-interval '90 days' or id in(select id from monitor_v2.alert_incidents where device_id=p_device and resolved_at is not null order by opened_at desc,id desc offset 1000 limit 500)) order by resolved_at limit 500
 ) v where a.device_id=p_device and a.id=v.id;
end $$;
revoke execute on function monitor_v2.set_alert_rule(uuid,uuid,text,boolean,double precision,double precision,integer,integer),monitor_v2.ack_alert(uuid,uuid,uuid),monitor_v2.evaluate_alerts(uuid,bigint,bigint,timestamptz),monitor_v2.maintain_alerts(uuid,timestamptz) from public,anon,authenticated;
grant execute on function monitor_v2.set_alert_rule(uuid,uuid,text,boolean,double precision,double precision,integer,integer),monitor_v2.ack_alert(uuid,uuid,uuid),monitor_v2.evaluate_alerts(uuid,bigint,bigint,timestamptz),monitor_v2.maintain_alerts(uuid,timestamptz) to service_role;
-- Owner-visible retained device export, without additional persistent data.
-- Each page is a read-only statement snapshot, not an MVCC backup across
-- requests. Telemetry revision/retention changes require restart. Mutable
-- control metadata is explicitly per-page, not transactionally frozen.
create function monitor_v2.device_export_page(p_device uuid,p_section text,p_after jsonb default null,p_snapshot jsonb default null,p_limit integer default 100)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare
 snap jsonb; source text; columns text; predicate text; keys text[]; types text[];
 cursor_sql text; order_sql text; compare_sql text; sql text;
 page jsonb:='[]'; last_key jsonb; r record; data jsonb; n integer:=0; total_bytes integer:=0;
 cap integer; more boolean:=false;
begin
 if p_device is null or p_section is null or p_limit is null or p_limit not between 1 and 100
   or (p_after is not null and (jsonb_typeof(p_after)<>'array' or p_snapshot is null or octet_length(p_after::text)>1024))
   or (p_snapshot is not null and (jsonb_typeof(p_snapshot)<>'object' or octet_length(p_snapshot::text)>1024))
 then raise exception 'invalid export request' using errcode='22023';end if;
 -- Explicit RLS owner check precedes all section access. No service-only
 -- credentials, internal fingerprints, fences or notification payloads.
 if not exists(select 1 from monitor_v2.devices where id=p_device)
 then raise exception 'device not owned' using errcode='42501';end if;
 select jsonb_build_object('active_producer',l.active_producer_key::text,'state_revision',l.state_revision::text,
 'revision',l.commit_revision::text,'retention_epoch',l.retention_epoch::text)
 into snap from monitor_v2.device_live l where l.device_id=p_device;
 snap:=coalesce(snap,'{"unregistered":true}'::jsonb);
 -- All table names, columns, joins, predicates, cursor expressions and
 -- SQL types below are constants, not derived from request strings.
 predicate:='t.device_id=$1';cap:=p_limit;
 case p_section
 when 'device' then source:='monitor_v2.devices t';columns:='t.id,t.name';predicate:='t.id=$1';keys:=array['id'];types:=array['uuid'];
 when 'client_names' then source:='monitor_v2.client_names t';columns:='t.device_id,t.client_id,t.name';keys:=array['client_id'];types:=array['text'];
 when 'producers' then source:='monitor_v2.producers t';columns:='t.id,t.device_id,t.boot_id,t.producer_id';keys:=array['id'];types:=array['bigint'];
 when 'receipts' then source:='monitor_v2.receipts t';columns:='t.id,t.device_id,t.producer_key,t.received_at';keys:=array['id'];types:=array['bigint'];
 when 'observations' then
  source:='monitor_v2.observations t join monitor_v2.producers p on p.id=t.producer_key';predicate:='p.device_id=$1';
  columns:='t.producer_key,t.stream_id,t.seq,t.source_ms,t.interval_start_ms,t.policy_revision,t.interval_start_at,t.observed_at,t.effective_at,t.clock_quality,t.status,t.receipt_key,t.detail_offset,t.structural_id,t.cpu_pct,t.load1,t.mem_total_kb,t.mem_available_kb,t.temp_c,t.rx_bytes_delta,t.tx_bytes_delta';
  keys:=array['producer_key','stream_id','seq'];types:=array['bigint','smallint','bigint'];
 when 'detail_blocks' then
  source:='monitor_v2.observation_blocks t join monitor_v2.receipts r on r.id=t.id';columns:='t.id,t.first_effective_at,t.last_effective_at,t.items';predicate:='r.device_id=$1';
  keys:=array['id'];types:=array['bigint'];cap:=least(p_limit,8);
 when 'structures' then source:='monitor_v2.structural_versions t';columns:='t.id,t.device_id,t.boot_id,t.kind,t.payload';keys:=array['id'];types:=array['bigint'];cap:=least(p_limit,32);
 when 'live' then source:='monitor_v2.device_live t';columns:='t.device_id,t.active_producer_key,t.state_revision,t.structure_revision,t.commit_revision,t.retention_epoch,t.last_receipt_at,t.last_active_receipt_at,t.registered_at,t.summary';keys:=array['device_id'];types:=array['uuid'];
 when 'latest_collectors' then source:='monitor_v2.collector_latest t';columns:='t.device_id,t.stream_id,t.producer_key,t.seq,t.source_ms,t.interval_start_ms,t.observed_at,t.effective_at,t.clock_quality,t.status,t.policy_revision,t.commit_revision,t.values_json,t.detail';keys:=array['stream_id'];types:=array['smallint'];cap:=least(p_limit,8);
 when 'latest_structures' then source:='monitor_v2.structural_latest t';columns:='t.device_id,t.kind,t.structural_id,t.producer_key,t.seq,t.source_ms,t.effective_at,t.commit_revision';keys:=array['kind'];types:=array['text'];
 when 'rollups' then source:='monitor_v2.metric_rollups t';columns:='t.device_id,t.stream_id,t.resolution,t.bucket,t.commit_revision,t.sample_count,t.valid_status_count,t.gauge_min,t.gauge_max,t.gauge_sum,t.gauge_count,t.secondary_min,t.secondary_max,t.secondary_sum,t.secondary_count,t.cpu_duration_ms,t.cpu_weighted_sum,t.rx_sum,t.tx_sum,t.rx_count,t.tx_count,t.rx_interval_ms,t.tx_interval_ms';keys:=array['stream_id','resolution','bucket'];types:=array['smallint','text','timestamptz'];
 when 'billing_buckets' then source:='monitor_v2.traffic_buckets t';columns:='t.device_id,t.bucket,t.scope,t.rx_bytes,t.tx_bytes,t.rx_count,t.tx_count,t.rx_covered_ms,t.tx_covered_ms,t.rx_wall,t.tx_wall,t.rx_wall_limited,t.tx_wall_limited';keys:=array['scope','bucket'];types:=array['text','timestamptz'];
 when 'billing_boundaries' then source:='monitor_v2.traffic_boundary t';columns:='t.device_id,t.boot_id,t.boot_key,t.start_ms,t.start_at,t.end_at,t.duration_ms,t.rx_bytes,t.tx_bytes,t.wan_rx_bytes,t.wan_tx_bytes,t.usbwan_rx_bytes,t.usbwan_tx_bytes,(select jsonb_object_agg(c.scope,jsonb_build_object(''rx_bytes'',v.rx_bytes::text,''tx_bytes'',v.tx_bytes::text)) from unnest(t.dynamic_scopes) v join monitor_v2.traffic_scope_catalog c on c.device_id=t.device_id and c.scope_key=v.scope_key) as dynamic_scopes';keys:=array['boot_key','start_ms','duration_ms','start_at','end_at'];types:=array['bigint','bigint','bigint','timestamptz','timestamptz'];
 when 'billing_unallocated' then source:='monitor_v2.traffic_unallocated t';columns:='t.device_id,t.received_day,t.scope,t.rx_bytes,t.tx_bytes,t.rx_count,t.tx_count,t.rx_covered_ms,t.tx_covered_ms';keys:=array['scope','received_day'];types:=array['text','date'];
 when 'billing_scopes' then source:='monitor_v2.traffic_scope_catalog t';columns:='t.device_id,t.scope,t.first_received_at';keys:=array['scope'];types:=array['text'];
 when 'billing_policies' then source:='monitor_v2.billing_policies t';columns:='t.device_id,t.revision,t.start_day,t.timezone,t.effective_at,t.quota_gb,t.scope';keys:=array['revision'];types:=array['bigint'];
 when 'alert_rules' then source:='monitor_v2.alert_rules t';columns:='t.device_id,t.metric,t.enabled,t.threshold,t.hysteresis,t.duration_s,t.max_gap_s';keys:=array['metric'];types:=array['text'];
 when 'alert_incidents' then source:='monitor_v2.alert_incidents t';columns:='t.device_id,t.id,t.metric,t.opened_at,t.resolved_at,t.acknowledged_at,t.value';keys:=array['id'];types:=array['uuid'];
 when 'diagnostic_requests' then source:='monitor_v2.diagnostic_requests t';columns:='t.device_id,t.id,t.kind,t.created_at,t.expires_at,t.producer_key,t.claimed_ms,t.completed_at,t.result_seq,t.cancelled_at,t.failed_at,t.failure_reason';keys:=array['id'];types:=array['uuid'];
 else raise exception 'invalid export section' using errcode='22023';
 end case;
 if p_after is not null and (jsonb_array_length(p_after)<>cardinality(keys) or exists(select 1 from jsonb_array_elements(p_after) j where jsonb_typeof(j)<>'string'))
 then raise exception 'invalid export cursor' using errcode='22023';end if;
 if p_snapshot is not null and p_snapshot<>snap then
  return jsonb_build_object('device_id',p_device,'section',p_section,'snapshot',snap,'reset_required',true);
 end if;
 select string_agg(format('t.%I::text',k),',' order by ord),string_agg(format('t.%I',k),',' order by ord),
 string_agg(format('($2->>%s)::%s',ord-1,types[ord]),',' order by ord)
 into cursor_sql,order_sql,compare_sql from unnest(keys) with ordinality v(k,ord);
 sql:=format('select jsonb_build_array(%s) cursor, (select to_jsonb(r) from (select %s) r) data from %s where %s and ($2 is null or (%s)>(%s)) order by %s limit $3',cursor_sql,columns,source,predicate,order_sql,compare_sql,order_sql);
 for r in execute sql using p_device,p_after,cap+1 loop
  if n>=cap then more:=true;exit;end if;
  -- Top-level SQL numerics are encoded as decimal strings; raw wire detail
  -- retains its existing typed JSON encoding (including exact byte strings).
  select jsonb_object_agg(k,case when jsonb_typeof(v)='number' then to_jsonb(v#>>'{}') else v end) into data
   from jsonb_each(r.data) as e(k,v);
  if octet_length(data::text)>1048576 then raise exception 'export record exceeds page size' using errcode='22023';end if;
  if total_bytes+octet_length(data::text)>1048576 then more:=true;exit;end if;
  total_bytes:=total_bytes+octet_length(data::text);
  page:=page||jsonb_build_array(data);last_key:=r.cursor;n:=n+1;
 end loop;
 return jsonb_build_object('device_id',p_device,'section',p_section,'snapshot',snap,'reset_required',false,
  'observed_at',statement_timestamp(),'rows',page,'next',case when more then last_key end,'has_more',more,
  'numeric_encoding','top-level SQL numbers are decimal strings; nested wire JSON preserves its original encoding',
  'consistency','telemetry revision guarded; mutable control rows observed per page; not a database backup');
end $$;
revoke execute on function monitor_v2.device_export_page(uuid,text,jsonb,jsonb,integer) from public,anon,service_role;
grant execute on function monitor_v2.device_export_page(uuid,text,jsonb,jsonb,integer) to authenticated;

-- Owner-managed display names are metadata, not telemetry identities.
-- No raw MAC or device credential is accepted as a client key.
create table monitor_v2.client_names(
 device_id uuid not null references monitor_v2.devices(id) on delete cascade,
 client_id text not null check(client_id~'^[a-f0-9]{32}$'),
 name text not null check(length(name) between 1 and 80 and name=btrim(name) and name!~'[[:cntrl:]]'),
 primary key(device_id,client_id)
);
alter table monitor_v2.client_names enable row level security;
revoke all on monitor_v2.client_names from public,anon,authenticated,service_role;
grant select on monitor_v2.client_names to authenticated;
grant select,insert,update,delete on monitor_v2.client_names to service_role;
create policy client_names_owner on monitor_v2.client_names for select to authenticated
 using(exists(select 1 from monitor_v2.devices d where d.id=client_names.device_id));

create function monitor_v2.rename_device(p_owner uuid,p_device uuid,p_expected text,p_name text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare current_name text; next_name text:=btrim(p_name);
begin
 if p_owner is null or p_device is null or p_expected is null or length(p_expected) not between 1 and 128
 or next_name is null or length(next_name) not between 1 and 128 or next_name~'[[:cntrl:]]'
 then raise exception 'invalid display name' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_owner::text,24612));
 select name into current_name from monitor_v2.devices where id=p_device and owner_id=p_owner for update;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 -- Lost acknowledgement may be retried without changing another name.
 if current_name=next_name then return jsonb_build_object('device_id',p_device,'name',current_name);end if;
 if current_name<>p_expected then raise exception 'device name changed' using errcode='40001';end if;
 update monitor_v2.devices set name=next_name where id=p_device;
 return jsonb_build_object('device_id',p_device,'name',next_name);
end $$;

create function monitor_v2.set_client_name(p_owner uuid,p_device uuid,p_client text,p_expected text,p_name text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare current_name text; next_name text:=nullif(btrim(p_name),'');
begin
 if p_owner is null or p_device is null or p_client is null or p_client!~'^[a-f0-9]{32}$'
 or (p_expected is not null and length(p_expected) not between 1 and 80)
 or (next_name is not null and (length(next_name)>80 or next_name~'[[:cntrl:]]'))
 then raise exception 'invalid client name' using errcode='22023';end if;
 -- Same owner lock as erase/enrollment, bounded durable user metadata.
 perform pg_advisory_xact_lock(hashtextextended(p_owner::text,24612));
 perform 1 from monitor_v2.devices where id=p_device and owner_id=p_owner for update;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 select name into current_name from monitor_v2.client_names where device_id=p_device and client_id=p_client;
 if current_name is distinct from next_name then
  if current_name is distinct from p_expected then raise exception 'client name changed' using errcode='40001';end if;
  if next_name is null then
   delete from monitor_v2.client_names where device_id=p_device and client_id=p_client;
  else
   if current_name is null and exists(select 1 from monitor_v2.client_names where device_id=p_device order by client_id offset 255 limit 1)
   then raise exception 'client name quota' using errcode='P0001';end if;
   insert into monitor_v2.client_names values(p_device,p_client,next_name)
   on conflict(device_id,client_id) do update set name=excluded.name;
  end if;
 end if;
 return jsonb_build_object('device_id',p_device,'client_id',p_client,'name',next_name);
end $$;
revoke execute on function monitor_v2.rename_device(uuid,uuid,text,text),monitor_v2.set_client_name(uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function monitor_v2.rename_device(uuid,uuid,text,text),monitor_v2.set_client_name(uuid,uuid,text,text,text) to service_role;
