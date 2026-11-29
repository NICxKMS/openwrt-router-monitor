-- Router timezone is the default. Keep observations in UTC and validate zone
-- names before evaluating any calendar boundary.
create function public.effective_billing_timezone(p_device_id uuid) returns text
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare chosen text;reported text;
begin
 select d.config->>'billing_timezone',l.detail->>'router_timezone' into chosen,reported
 from public.devices d left join public.device_latest l on l.device_id=d.id where d.id=p_device_id;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 if chosen is not null and chosen<>'router' and chosen~'^[A-Za-z0-9_+/-]+$' and length(chosen)<=80
    and exists(select 1 from pg_timezone_names where name=chosen) then return chosen;end if;
 if reported is not null and reported~'^[A-Za-z0-9_+/-]+$' and length(reported)<=80
    and exists(select 1 from pg_timezone_names where name=reported) then return reported;end if;
 return 'UTC';
end $$;
revoke execute on function public.effective_billing_timezone(uuid) from public,anon;
grant execute on function public.effective_billing_timezone(uuid) to authenticated,service_role;
create or replace function public.billing_usage(p_device_id uuid,p_as_of timestamptz default now()) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare cfg jsonb;zone_name text;billing_day int;month_start date;cycle_start date;cycle_end date;previous_start date;
 start_at timestamptz;end_at timestamptz;prev_at timestamptz;result jsonb;
begin
 select config into cfg from public.devices where id=p_device_id;
 if not found then raise exception 'device not owned' using errcode='42501';end if;
 if p_as_of is null or p_as_of>now()+interval '5 minutes' or p_as_of<now()-interval '400 days' then
  raise exception 'invalid billing date' using errcode='22023';end if;
 zone_name:=public.effective_billing_timezone(p_device_id);
 billing_day:=least(31,greatest(1,coalesce((cfg->>'billing_day')::int,1)));
 month_start:=date_trunc('month',p_as_of at time zone zone_name)::date;
 cycle_start:=month_start+least(billing_day,extract(day from (month_start+interval '1 month - 1 day'))::int)-1;
 if cycle_start>(p_as_of at time zone zone_name)::date then month_start:=(month_start-interval '1 month')::date;end if;
 cycle_start:=month_start+least(billing_day,extract(day from (month_start+interval '1 month - 1 day'))::int)-1;
 cycle_end:=(month_start+interval '1 month')::date+least(billing_day,extract(day from (month_start+interval '2 months - 1 day'))::int)-1;
 previous_start:=(month_start-interval '1 month')::date+least(billing_day,extract(day from (month_start-interval '1 day'))::int)-1;
 start_at:=cycle_start::timestamp at time zone zone_name;
 end_at:=cycle_end::timestamp at time zone zone_name;
 prev_at:=previous_start::timestamp at time zone zone_name;
 -- Whole aligned buckets are exact sums of observed deltas. For an unusual
 -- timezone offset crossing a quarter-hour boundary, apportion the edge
 -- bucket and explicitly mark that estimate. Current open buckets are NOT
 -- prorated: they contain only observations accepted so far.
 with windows(label,lo,hi) as (values ('current',start_at,end_at),('previous',prev_at,start_at)),
 portions as (
  select w.label,b.role,b.bucket,b.rx_bytes,b.tx_bytes,b.coverage_s,b.uncertain_intervals,
   extract(epoch from least(b.bucket+interval '15 minutes',w.hi)-greatest(b.bucket,w.lo))::numeric/900 as fraction
  from windows w join public.bandwidth_buckets b on b.device_id=p_device_id
   and b.bucket>=w.lo-interval '15 minutes' and b.bucket<w.hi
   and b.bucket+interval '15 minutes'>w.lo and b.bucket<=p_as_of
 ), totals as (
  select label,role,sum(round(rx_bytes*fraction)) rx_bytes,sum(round(tx_bytes*fraction)) tx_bytes,
   sum(coverage_s*fraction::float8) coverage_s,sum(uncertain_intervals)+count(*) filter(where fraction<>1) uncertain_intervals,
   min(bucket) first_bucket,max(bucket) last_bucket
  from portions group by 1,2
 )
 select jsonb_object_agg(w.label,coalesce((select jsonb_agg(to_jsonb(t)-'label' order by role) from totals t where t.label=w.label),'[]'::jsonb))
 into result from windows w;
 return result||jsonb_build_object('timezone',zone_name,'cycle_start',cycle_start,'cycle_end',cycle_end,'previous_start',previous_start,'as_of',p_as_of);
end $$;
revoke execute on function public.billing_usage(uuid,timestamptz) from public,anon;
grant execute on function public.billing_usage(uuid,timestamptz) to authenticated,service_role;

create or replace function public.billing_daily(p_device_id uuid,p_from date,p_through date)
returns table(device_id uuid,day date,interface_name text,role text,rx_bytes numeric,tx_bytes numeric,coverage_s double precision,uncertain_intervals bigint)
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare zone_name text;
begin
 zone_name:=public.effective_billing_timezone(p_device_id);
 if p_from is null or p_through is null or p_through<p_from or p_through-p_from>400 then
  raise exception 'invalid daily range' using errcode='22023';end if;
 return query with windows as (
  select d::date as local_day,d::timestamp at time zone zone_name as lo,
   (d::date+1)::timestamp at time zone zone_name as hi
  from generate_series(p_from::timestamp,p_through::timestamp,interval '1 day') d
 ), portions as (
  select w.local_day,b.interface_name,b.role,b.rx_bytes,b.tx_bytes,b.coverage_s,b.uncertain_intervals,
   extract(epoch from least(b.bucket+interval '15 minutes',w.hi)-greatest(b.bucket,w.lo))::numeric/900 as fraction
  from windows w join public.bandwidth_buckets b on b.device_id=p_device_id
    and b.bucket>=w.lo-interval '15 minutes' and b.bucket<w.hi and b.bucket+interval '15 minutes'>w.lo
 )
 select p_device_id,p.local_day,p.interface_name,p.role,sum(round(p.rx_bytes*p.fraction)),sum(round(p.tx_bytes*p.fraction)),
  sum(p.coverage_s*p.fraction::float8),(sum(p.uncertain_intervals)+count(*) filter(where p.fraction<>1))::bigint
 from portions p group by 1,2,3,4 order by 2 desc,3,4;
end $$;
revoke execute on function public.billing_daily(uuid,date,date) from public,anon;
grant execute on function public.billing_daily(uuid,date,date) to authenticated,service_role;

alter table public.devices alter column config set default '{"sample_interval":10,"upload_interval":60,"wifi_interval":30,"process_interval":60,"detail_interval":300,"buffer_kb":2048,"logs_enabled":true,"log_severity":5,"privacy_addresses":false,"diagnostics_enabled":false,"retention_raw_days":3,"retention_logs_days":7,"monthly_quota_gb":0,"billing_day":1,"billing_timezone":"router"}'::jsonb;

-- Retire the legacy daily table from online maintenance; preserve its contents for the one-time offline migration.
-- Conservative freshness deadline accounts for both effective sampling and uploads.
-- Align offline detection with reported upload cadence and preserve quota alerts across an incomplete ledger.
create or replace function private.maintenance_impl(p_force_retention boolean) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d public.devices;r public.alert_rules;prev timestamptz;started timestamptz:=clock_timestamp();n int;deleted int:=0;cycle date;usage numeric;prev_retention timestamptz;run_retention boolean;reported_upload numeric;reported_sample numeric;upload_s int;sample_s int;billing jsonb;cycle_begin timestamptz;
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
   if usage>=(d.config->>'monthly_quota_gb')::numeric*1000000000 then
    perform private.set_alert(d.id,'monthly_quota',true,'Configured monthly Internet traffic quota reached');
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

-- Old daily totals are an offline source only, not a second live history API.
revoke select on public.bandwidth_daily from authenticated,anon;
