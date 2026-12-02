-- Run as project postgres in the dedicated Supabase SQL editor after all approved migrations.
-- Set the channel below to match the actual target; Beta intentionally freezes telemetry.
-- Read-only checks. No credentials or sample telemetry are inserted.
begin read only;
set local nicx.smoke_channel = 'stable'; -- change to beta for the frozen Preview project
do $$
declare t text; channel text:=current_setting('nicx.smoke_channel');begin
 if channel not in ('stable','beta') then raise exception 'invalid smoke channel';end if;
 foreach t in array array['devices','device_latest','metric_samples','system_logs','diagnostics','boot_sessions','alerts','alert_rules','metric_rollups','bandwidth_daily','bandwidth_buckets','bandwidth_history_days','client_names','enrollment_tokens'] loop
  if not (select relrowsecurity from pg_class where oid=('public.'||t)::regclass) then raise exception 'RLS missing: %',t;end if;
  if t<>'device_latest' and exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
   raise exception 'monitor table incorrectly published: %',t;
  end if;
 end loop;
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in('public','private') and p.prosecdef and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))) then raise exception 'privileged RPC exposed';end if;
 foreach t in array array[
  'public.history(uuid,timestamptz,timestamptz)',
  'public.history_tail(uuid,timestamptz,timestamptz,timestamptz)',
  'public.history_frozen(uuid,timestamptz,timestamptz)',
  'public.historical_snapshot(uuid,timestamptz,timestamptz)',
  'public.billing_usage(uuid,timestamptz)',
  'public.billing_daily(uuid,date,date)',
  'public.raw_retention(uuid)'
 ] loop
  if not has_function_privilege('authenticated',t,'execute') or has_function_privilege('anon',t,'execute') then
   raise exception 'owner RPC privilege mismatch: %',t;
  end if;
 end loop;
 foreach t in array array[
  'public.set_notification_preference(uuid,uuid,boolean)',
  'public.claim_notification_attempts(integer,uuid)',
  'public.claim_notification_attempts(integer)',
  'public.resource_usage()'
 ] loop
  if not has_function_privilege('service_role',t,'execute') or has_function_privilege('anon',t,'execute') or has_function_privilege('authenticated',t,'execute') then
   raise exception 'service RPC privilege mismatch: %',t;
  end if;
 end loop;
 if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='device_latest' and column_name='effective_at' and data_type='timestamp with time zone') then
  raise exception 'latest effective observation timestamp missing';
 end if;
 if has_table_privilege('anon','public.bandwidth_history_days','select') or has_table_privilege('authenticated','public.bandwidth_history_days','insert') or has_table_privilege('authenticated','public.bandwidth_history_days','update') or has_table_privilege('authenticated','public.bandwidth_history_days','delete') then raise exception 'historical import privilege mismatch';end if;
 if not has_table_privilege('authenticated','public.bandwidth_history_days','select') or has_table_privilege('authenticated','public.bandwidth_daily','select') then raise exception 'historical table grant mismatch';end if;
 if not exists(select 1 from storage.buckets where id='router-diagnostics' and not public) then raise exception 'private bucket missing';end if;
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='device_latest') then raise exception 'latest publication missing';end if;
 if channel='stable' then
  if not exists(select 1 from cron.job where jobname='nicx-router-maintenance' and active and schedule='* * * * *') then raise exception 'maintenance cron missing';end if;
  if not exists(select 1 from cron.job where jobname='nicx-router-cron-log-retention' and active) then raise exception 'cron log cleanup missing';end if;
 else
  if exists(select 1 from cron.job where jobname='nicx-router-maintenance' and active) then raise exception 'frozen Beta maintenance must be inactive';end if;
  if exists(select 1 from private.device_credentials) then raise exception 'frozen Beta contains live router credentials';end if;
 end if;
end $$;
select * from public.resource_usage();
rollback;
