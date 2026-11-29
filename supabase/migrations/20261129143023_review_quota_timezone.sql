-- Match accepted IANA spelling and retain observed quota breach evidence across ledger gaps.
create table private.quota_evidence(
 device_id uuid primary key references public.devices(id) on delete cascade,
 cycle_start timestamptz not null,peak_bytes numeric not null check(peak_bytes>=0),
 breach_quota_bytes numeric not null check(breach_quota_bytes>0)
);
alter table private.quota_evidence enable row level security;
revoke all on private.quota_evidence from public,anon,authenticated;
create or replace function public.effective_billing_timezone(p_device_id uuid) returns text
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare chosen text;reported text;
begin
 select d.config->>'billing_timezone',l.detail->>'router_timezone' into chosen,reported
 from public.devices d left join public.device_latest l on l.device_id=d.id where d.id=p_device_id;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 if chosen is not null and chosen<>'router' and chosen~'^[A-Za-z0-9_+/-]+$' and length(chosen)<=80
    and exists(select 1 from pg_timezone_names where lower(name)=lower(chosen)) then return (select name from pg_timezone_names where lower(name)=lower(chosen) order by name limit 1);end if;
 if reported is not null and reported~'^[A-Za-z0-9_+/-]+$' and length(reported)<=80
    and exists(select 1 from pg_timezone_names where lower(name)=lower(reported)) then return (select name from pg_timezone_names where lower(name)=lower(reported) order by name limit 1);end if;
 return 'UTC';
end $$;
revoke execute on function public.effective_billing_timezone(uuid) from public,anon;
grant execute on function public.effective_billing_timezone(uuid) to authenticated,service_role;
create or replace function private.maintenance_impl(p_force_retention boolean) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d public.devices;r public.alert_rules;prev timestamptz;started timestamptz:=clock_timestamp();n int;deleted int:=0;cycle date;usage numeric;prev_retention timestamptz;run_retention boolean;reported_upload numeric;reported_sample numeric;upload_s int;sample_s int;billing jsonb;cycle_begin timestamptz;quota_bytes numeric;evidence private.quota_evidence;
begin
 if not pg_try_advisory_xact_lock(628193751) then return '{"skipped":true}'::jsonb;end if;
 select last_run_at,last_retention_at into prev,prev_retention from private.maintenance_state where singleton for update;
 run_retention:=p_force_retention or prev_retention is null or prev_retention<=now()-interval '5 minutes'
  or exists(select 1 from private.storage_budget where singleton and live_bytes>=335544320);
 for d in select * from public.devices where revoked_at is null loop
  upload_s:=coalesce((d.config->>'upload_interval')::int,60);
  sample_s:=least(300,greatest(30,coalesce((d.config->>'sample_interval')::int,10)*3));
  select case when jsonb_typeof(l.detail#>'{cadence,upload_s}')='number' then (l.detail#>>'{cadence,upload_s}')::numeric end,
         case when jsonb_typeof(l.detail#>'{cadence,sample_s}')='number' then (l.detail#>>'{cadence,sample_s}')::numeric end
   into reported_upload,reported_sample from public.device_latest l where l.device_id=d.id;
  if reported_upload between 15 and 900 and reported_upload=trunc(reported_upload) then upload_s:=reported_upload::int;end if;
  if reported_sample between 5 and 300 and reported_sample=trunc(reported_sample) then sample_s:=reported_sample::int;end if;
  perform private.set_alert(d.id,'offline',coalesce(d.last_seen_at,d.created_at)<now()-make_interval(secs=>greatest(120,3*greatest(upload_s,sample_s))),'Router has stopped sending telemetry','critical');
  perform private.set_alert(d.id,'cloud_gap',prev is not null and prev<now()-interval '5 minutes','Cloud maintenance was delayed; the outage may affect multiple devices','warning');
  -- Thresholds evaluate every new latest sample at ingest, never infer sustained load
  -- from wall time while the router is quiet. Maintenance closes disabled rules.
  for r in select * from public.alert_rules where device_id=d.id and not enabled loop
   perform private.set_alert(d.id,r.id::text,false,'Rule disabled');
   delete from private.alert_state where rule_id=r.id;
  end loop;
  if coalesce((d.config->>'monthly_quota_gb')::numeric,0)>0 then
   billing:=public.billing_usage(d.id,now());
   cycle_begin:=(billing->>'cycle_start')::date::timestamp at time zone (billing->>'timezone');
   select sum(case when v->>'rx_bytes' is not null or v->>'tx_bytes' is not null then coalesce((v->>'rx_bytes')::numeric,0)+coalesce((v->>'tx_bytes')::numeric,0) end)
    into usage from jsonb_array_elements(billing->'current') v;
   -- Observed usage is a lower-bound estimate. Never clear an established
   -- current-cycle breach merely because a new ledger has missing data.
   -- At the next cycle boundary close the old breach, then evaluate new usage.
   if exists(select 1 from public.alerts where device_id=d.id and rule_key='monthly_quota' and resolved_at is null and opened_at<cycle_begin) then
    perform private.set_alert(d.id,'monthly_quota',false,'Previous billing cycle ended');
   end if;
   quota_bytes:=(d.config->>'monthly_quota_gb')::numeric*1000000000;
   select * into evidence from private.quota_evidence where device_id=d.id and cycle_start=cycle_begin;
   -- Store the observed high-water mark only when a breach has been proven.
   -- An incomplete subsequent ledger cannot erase that evidence.
   if greatest(usage,evidence.peak_bytes)>=quota_bytes then
    insert into private.quota_evidence as e(device_id,cycle_start,peak_bytes,breach_quota_bytes)
    values(d.id,cycle_begin,greatest(usage,evidence.peak_bytes),quota_bytes)
    on conflict(device_id) do update set cycle_start=excluded.cycle_start,peak_bytes=excluded.peak_bytes,breach_quota_bytes=excluded.breach_quota_bytes
    where (e.cycle_start,e.peak_bytes,e.breach_quota_bytes) is distinct from (excluded.cycle_start,excluded.peak_bytes,excluded.breach_quota_bytes);
    perform private.set_alert(d.id,'monthly_quota',true,'Configured monthly Internet traffic quota reached');
   elsif evidence.breach_quota_bytes is not null and quota_bytes>evidence.breach_quota_bytes then
    -- Explicitly raising the threshold above all known breach evidence
    -- invalidates the old breach. Unchanged limits retain their alert.
    perform private.set_alert(d.id,'monthly_quota',false,'Configured quota raised above observed breach');
   end if;
  else perform private.set_alert(d.id,'monthly_quota',false,'Quota disabled');end if;
 end loop;
 if run_retention then
 -- Bounded batches avoid a single maintenance transaction deleting an unbounded backlog.
 with doomed as materialized (
  select s.device_id,s.boot_id,s.seq from public.metric_samples s join public.devices retention_device on retention_device.id=s.device_id
  where s.received_at<now()-make_interval(days=>least(7,greatest(1,coalesce((retention_device.config->>'retention_raw_days')::int,3)))) order by s.received_at limit 5000),
 watermarks as (update public.boot_sessions b set discarded_through_seq=greatest(b.discarded_through_seq,x.seq) from (select device_id,boot_id,max(seq) seq from doomed group by device_id,boot_id)x where b.device_id=x.device_id and b.boot_id=x.boot_id)
 delete from public.metric_samples where(device_id,boot_id,seq) in(select device_id,boot_id,seq from doomed);
 get diagnostics n=row_count;deleted:=deleted+n;
 with doomed as materialized (select s.id,s.device_id,s.boot_id,s.seq from public.system_logs s join public.devices retention_device on retention_device.id=s.device_id
 where s.received_at<now()-make_interval(days=>least(30,greatest(1,coalesce((retention_device.config->>'retention_logs_days')::int,7)))) order by s.received_at limit 5000),
 watermarks as (update public.boot_sessions b set discarded_log_through_seq=greatest(b.discarded_log_through_seq,x.seq) from (select device_id,boot_id,max(seq) seq from doomed group by device_id,boot_id)x where b.device_id=x.device_id and b.boot_id=x.boot_id)
 delete from public.system_logs where id in(select id from doomed);
 get diagnostics n=row_count;deleted:=deleted+n;
 -- Hard per-device caps protect against log storms, separate from age retention.
 with doomed as materialized (select id,device_id,boot_id,seq from(select id,device_id,boot_id,seq,row_number() over(partition by device_id order by received_at desc,id desc) rn from public.system_logs)x where rn>10000 limit 5000),
 watermarks as (update public.boot_sessions b set discarded_log_through_seq=greatest(b.discarded_log_through_seq,x.seq) from (select device_id,boot_id,max(seq) seq from doomed group by device_id,boot_id)x where b.device_id=x.device_id and b.boot_id=x.boot_id)
 delete from public.system_logs where id in(select id from doomed);
 get diagnostics n=row_count;deleted:=deleted+n;
 with doomed as materialized (select device_id,boot_id,seq from(select device_id,boot_id,seq,row_number() over(partition by device_id order by received_at desc,seq desc) rn from public.metric_samples)x where rn>30000 limit 5000),
 watermarks as (update public.boot_sessions b set discarded_through_seq=greatest(b.discarded_through_seq,x.seq) from (select device_id,boot_id,max(seq) seq from doomed group by device_id,boot_id)x where b.device_id=x.device_id and b.boot_id=x.boot_id)
 delete from public.metric_samples where(device_id,boot_id,seq) in(select device_id,boot_id,seq from doomed);
 get diagnostics n=row_count;deleted:=deleted+n;
 -- Delete trigger preserves object paths in an outbox for Storage API cleanup.
 delete from public.diagnostics where id in(select id from(select id,object_path,created_at,row_number() over(partition by device_id order by created_at desc) rn from public.diagnostics)x where (created_at<now()-interval '7 days' or rn>50) limit 1000);
 get diagnostics n=row_count;deleted:=deleted+n;
 delete from public.metric_rollups where (device_id,resolution_s,bucket) in(select device_id,resolution_s,bucket from public.metric_rollups where bucket<now()-case resolution_s when 60 then interval '30 days' when 900 then interval '180 days' when 3600 then interval '365 days' else interval '400 days' end order by bucket limit 5000);
 delete from public.bandwidth_buckets where (device_id,bucket,role,interface_name) in(select device_id,bucket,role,interface_name from public.bandwidth_buckets where bucket<now()-interval '400 days' order by bucket limit 5000);
 delete from private.ingest_batches where (device_id,batch_id) in(select device_id,batch_id from private.ingest_batches where received_at<now()-interval '8 days' limit 5000);
 delete from public.enrollment_tokens where id in(select id from public.enrollment_tokens where expires_at<now()-interval '1 day' limit 1000);
 delete from public.alerts where id in(select id from public.alerts where resolved_at<now()-interval '90 days' limit 1000);
 delete from private.notification_queue where id in(select id from private.notification_queue where delivered_at<now()-interval '7 days' or created_at<now()-interval '30 days' limit 1000);
 end if;
 update private.maintenance_state set last_run_at=now(),last_retention_at=case when run_retention then now() else last_retention_at end,last_duration_ms=extract(epoch from clock_timestamp()-started)*1000 where singleton;
 return jsonb_build_object('deleted',deleted,'completed_at',now(),'retention_ran',run_retention);
end $$;

