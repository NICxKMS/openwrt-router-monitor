-- Preserve minute-level alert evaluation while running expensive retention scans
-- every five minutes, or immediately under budget pressure or on manual request.
alter table private.maintenance_state add column last_retention_at timestamptz;
alter table public.devices alter column config set default
'{"sample_interval":10,"upload_interval":60,"wifi_interval":30,"process_interval":60,"detail_interval":300,"buffer_kb":2048,"logs_enabled":true,"log_severity":5,"privacy_addresses":false,"diagnostics_enabled":false,"retention_raw_days":3,"retention_logs_days":7,"monthly_quota_gb":0,"billing_day":1}'::jsonb;
-- Existing enrolled devices keep their explicitly stored settings.
create function private.maintenance_impl(p_force_retention boolean) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d public.devices;r public.alert_rules;prev timestamptz;started timestamptz:=clock_timestamp();n int;deleted int:=0;cycle date;usage numeric;prev_retention timestamptz;run_retention boolean;
begin
 if not pg_try_advisory_xact_lock(628193751) then return '{"skipped":true}'::jsonb;end if;
 select last_run_at,last_retention_at into prev,prev_retention from private.maintenance_state where singleton for update;
 run_retention:=p_force_retention or prev_retention is null or prev_retention<=now()-interval '5 minutes'
  or exists(select 1 from private.storage_budget where singleton and live_bytes>=335544320);
 for d in select * from public.devices where revoked_at is null loop
  perform private.set_alert(d.id,'offline',coalesce(d.last_seen_at,d.created_at)<now()-make_interval(secs=>greatest(120,coalesce((d.config->>'upload_interval')::int,60)*3)),'Router has stopped sending telemetry','critical');
  perform private.set_alert(d.id,'cloud_gap',prev is not null and prev<now()-interval '5 minutes','Cloud maintenance was delayed; the outage may affect multiple devices','warning');
  -- Thresholds evaluate every new latest sample at ingest, never infer sustained load
  -- from wall time while the router is quiet. Maintenance closes disabled rules.
  for r in select * from public.alert_rules where device_id=d.id and not enabled loop
   perform private.set_alert(d.id,r.id::text,false,'Rule disabled');
   delete from private.alert_state where rule_id=r.id;
  end loop;
  if coalesce((d.config->>'monthly_quota_gb')::numeric,0)>0 then
   cycle:=(date_trunc('month',now() at time zone 'UTC')+make_interval(days=>least(28,greatest(1,coalesce((d.config->>'billing_day')::int,1)))-1))::date;
   if cycle>(now() at time zone 'UTC')::date then cycle:=(cycle-interval '1 month')::date;end if;
   select sum(coalesce(rx_bytes,0)+coalesce(tx_bytes,0)) into usage from public.bandwidth_daily where device_id=d.id and day>=cycle;
   perform private.set_alert(d.id,'monthly_quota',coalesce(usage,0)>=(d.config->>'monthly_quota_gb')::numeric*1000000000,'Configured monthly Internet traffic quota reached');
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
 delete from public.bandwidth_daily where (device_id,day,interface_name,role) in(select device_id,day,interface_name,role from public.bandwidth_daily where day<current_date-730 order by day limit 5000);
 delete from private.ingest_batches where (device_id,batch_id) in(select device_id,batch_id from private.ingest_batches where received_at<now()-interval '8 days' limit 5000);
 delete from public.enrollment_tokens where id in(select id from public.enrollment_tokens where expires_at<now()-interval '1 day' limit 1000);
 delete from public.alerts where id in(select id from public.alerts where resolved_at<now()-interval '90 days' limit 1000);
 delete from private.notification_queue where id in(select id from private.notification_queue where delivered_at<now()-interval '7 days' or created_at<now()-interval '30 days' limit 1000);
 end if;
 update private.maintenance_state set last_run_at=now(),last_retention_at=case when run_retention then now() else last_retention_at end,last_duration_ms=extract(epoch from clock_timestamp()-started)*1000 where singleton;
 return jsonb_build_object('deleted',deleted,'completed_at',now(),'retention_ran',run_retention);
end $$;
revoke execute on function private.maintenance_impl(boolean) from public,anon,authenticated;
create or replace function public.maintenance() returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select private.maintenance_impl(true)
$$;
create function public.maintenance_tick() returns jsonb language sql security definer set search_path=pg_catalog,public,private as $$
 select private.maintenance_impl(false)
$$;
revoke execute on function public.maintenance(),public.maintenance_tick() from public,anon,authenticated;
grant execute on function public.maintenance(),public.maintenance_tick() to service_role;
-- The embedded test database intentionally omits pg_cron. Hosted projects
-- must apply the original cron migration first; preserve the named schedule.
do $$ begin
 if exists(select 1 from pg_extension where extname='pg_cron') then
  perform cron.schedule('nicx-router-maintenance','* * * * *','select public.maintenance_tick();');
 end if;
end $$;
