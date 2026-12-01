
-- V2 owner control plane. No raw credential is persisted.
create table monitor_v2.enrollment_codes(
 owner_id uuid primary key references auth.users(id) on delete cascade,
 token_hash text not null unique check(token_hash~'^[0-9a-f]{64}$'),
 name text not null check(length(name) between 1 and 128),
 expires_at timestamptz not null
);
alter table monitor_v2.enrollment_codes enable row level security;
revoke all on monitor_v2.enrollment_codes from public,anon,authenticated,service_role;
grant select,insert,update,delete on monitor_v2.enrollment_codes to service_role;
create function monitor_v2.issue_enrollment(p_owner uuid,p_hash text,p_name text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare expiry timestamptz:=statement_timestamp()+interval '10 minutes';
begin
 if p_owner is null or p_hash is null or p_hash!~'^[0-9a-f]{64}$' or p_name is null or length(btrim(p_name)) not between 1 and 128 then raise exception 'invalid enrollment' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_owner::text,24612));
 if (select count(*) from monitor_v2.devices where owner_id=p_owner)>=5 then raise exception 'device limit' using errcode='P0001';end if;
 insert into monitor_v2.enrollment_codes values(p_owner,p_hash,btrim(p_name),expiry)
 on conflict(owner_id) do update set token_hash=excluded.token_hash,name=excluded.name,expires_at=excluded.expires_at;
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
 select * into e from monitor_v2.enrollment_codes where owner_id=own and token_hash=p_hash and expires_at>statement_timestamp() for update;
 if not found then raise exception 'expired enrollment' using errcode='28000';end if;
 if (select count(*) from monitor_v2.devices where owner_id=own)>=5 then raise exception 'device limit' using errcode='P0001';end if;
 insert into monitor_v2.devices values(p_device,own,e.name);
 insert into monitor_v2.credentials(device_id,token_hash) values(p_device,p_token_hash);
 delete from monitor_v2.enrollment_codes where owner_id=own;
 return jsonb_build_object('device_id',p_device);
end $$;
create function monitor_v2.change_credential(p_owner uuid,p_device uuid,p_new_hash text default null) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
begin
 if p_new_hash is not null and p_new_hash!~'^[0-9a-f]{64}$' then raise exception 'invalid credential hash' using errcode='22023';end if;
 if not exists(select 1 from monitor_v2.devices where id=p_device and owner_id=p_owner) then raise exception 'device not owned' using errcode='42501';end if;
 update monitor_v2.credentials set token_hash=coalesce(p_new_hash,token_hash),revoked=(p_new_hash is null) where device_id=p_device;
 if not found then raise exception 'credential not found' using errcode='22023';end if;
 -- A challenge belongs to the authorization epoch that issued it.
 delete from monitor_v2.registration_challenges where device_id=p_device;
 if p_new_hash is null then
  update monitor_v2.alert_incidents set resolved_at=statement_timestamp() where device_id=p_device and resolved_at is null;
  update monitor_v2.alert_rules set producer_key=null,last_ms=null,breach_ms=null where device_id=p_device;
  update monitor_v2.diagnostic_requests set cancelled_at=statement_timestamp()
   where device_id=p_device and completed_at is null and cancelled_at is null and failed_at is null and expires_at>statement_timestamp();
 end if;
 return jsonb_build_object('ok',true);
end $$;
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
 id uuid not null default gen_random_uuid(),metric text not null check(metric in ('cpu','memory','temperature','offline')),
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
