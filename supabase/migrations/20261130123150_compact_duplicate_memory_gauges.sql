-- Losslessly store the seven duplicate memory gauges only in their typed
-- columns. Keep an explicit observation marker; no old-row rewrite.
create function private.compact_sample_detail(p_sample jsonb) returns jsonb
language sql immutable set search_path=pg_catalog as $$
 select case when jsonb_typeof(p_sample->'mem_total_kb')='number'
  and jsonb_typeof(p_sample->'mem_available_kb')='number'
  and jsonb_typeof(p_sample->'mem_free_kb')='number'
  and jsonb_typeof(p_sample->'cached_kb')='number'
  and jsonb_typeof(p_sample->'slab_kb')='number'
  and jsonb_typeof(p_sample->'sreclaimable_kb')='number'
  and jsonb_typeof(p_sample->'sunreclaim_kb')='number'
  and p_sample#>'{detail,meminfo}'=jsonb_build_object(
    'mem_total_kb',p_sample->'mem_total_kb',
    'mem_available_kb',p_sample->'mem_available_kb',
    'mem_free_kb',p_sample->'mem_free_kb',
    'cached_kb',p_sample->'cached_kb',
    'slab_kb',p_sample->'slab_kb',
    'sreclaimable_kb',p_sample->'sreclaimable_kb',
    'sunreclaim_kb',p_sample->'sunreclaim_kb'
  )
  then jsonb_set(p_sample->'detail','{meminfo}','{"_from_sample_columns":true}'::jsonb)
  else p_sample->'detail' end
$$;
revoke execute on function private.compact_sample_detail(jsonb) from public,anon,authenticated;

create or replace function public.ingest_batch(p_token_hash text,p_batch jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,public,private as $$
declare d public.devices; c private.device_credentials; h text; b uuid; bid uuid; s public.metric_samples; log_row public.system_logs; max_u float8; session_origin timestamptz; sample_watermark bigint; log_watermark bigint; first_boot bool; latest_row public.device_latest; latest_changed bool:=false; accepted_samples public.metric_samples[]:=array[]::public.metric_samples[];low_storage bool;diag_accepted bool:=false;diag_request_id text;diag_reason text:='no_diagnostics';
begin
 -- Lock the device before its credential. Key-share locks for maintenance foreign keys can proceed.
 select x.* into d from public.devices x join private.device_credentials y on x.id=y.device_id where y.token_hash=p_token_hash and x.revoked_at is null for no key update of x;
 if not found then raise exception 'invalid device credential' using errcode='28000'; end if;
 select * into c from private.device_credentials where device_id=d.id and token_hash=p_token_hash for update;
 if not found then raise exception 'invalid device credential' using errcode='28000'; end if;
 if p_batch->>'schema_version' is distinct from '1' or (p_batch->>'device_id')::uuid is distinct from d.id or octet_length(p_batch::text)>98304
 or jsonb_typeof(p_batch->'samples') is distinct from 'array' or jsonb_array_length(p_batch->'samples')>12
 or jsonb_typeof(p_batch->'logs') is distinct from 'array' or jsonb_array_length(p_batch->'logs')>100 then raise exception 'invalid batch' using errcode='22023'; end if;
 b:=(p_batch->>'boot_id')::uuid; bid:=(p_batch->>'batch_id')::uuid;
 if b is null or bid is null then raise exception 'missing batch identity' using errcode='22023'; end if;
 select payload_hash,diagnostics_accepted,diagnostics_request_id,diagnostics_reason into h,diag_accepted,diag_request_id,diag_reason from private.ingest_batches where device_id=d.id and batch_id=bid;
 if found then
  if h<>md5(p_batch::text) then raise exception 'batch replay payload mismatch' using errcode='22023'; end if;
  update public.devices set last_seen_at=now() where id=d.id;
  return jsonb_build_object('accepted',true,'duplicate',true,'config',d.config,'diagnostics_accepted',diag_accepted,'diagnostics_request_id',coalesce(diag_request_id,p_batch#>>'{diagnostics,request_id}'),'diagnostics_reason',coalesce(diag_reason,'historical_unknown'));
 end if;
 -- SELECT INTO clears targets on NOT FOUND, so reinitialize the new receipt.
 diag_accepted:=false;diag_request_id:=null;diag_reason:='no_diagnostics';
 if c.window_start<=now()-interval '1 minute' then c.window_start:=now();c.window_count:=0;end if;
 if c.window_count>=10 then raise exception 'device rate limit exceeded' using errcode='P0001';end if;
 update private.device_credentials set window_start=c.window_start,window_count=c.window_count+1 where device_id=d.id;
 low_storage:=(select live_bytes>=335544320 from private.storage_budget where singleton);
 if (select live_bytes>=419430400 from private.storage_budget where singleton) then
  update public.devices set last_seen_at=now() where id=d.id;
  return jsonb_build_object('accepted',false,'duplicate',false,'reason','storage_budget','config',d.config,'diagnostics_accepted',false,'diagnostics_request_id',p_batch#>>'{diagnostics,request_id}','diagnostics_reason','storage_budget');
 end if;
 first_boot:=not exists(select 1 from public.boot_sessions where device_id=d.id and boot_id=b);
 if p_batch ? 'inventory' and octet_length((p_batch->'inventory')::text)>16384 then raise exception 'inventory too large';end if;
 select max((value->>'uptime_s')::float8) into max_u from jsonb_array_elements(p_batch->'samples');
 insert into public.boot_sessions(device_id,boot_id,inventory,uptime_origin_at) values(d.id,b,p_batch->'inventory',now()-make_interval(secs=>max_u)) on conflict(device_id,boot_id) do update set last_seen_at=now(),inventory=coalesce(excluded.inventory,boot_sessions.inventory),uptime_origin_at=coalesce(boot_sessions.uptime_origin_at,excluded.uptime_origin_at)
 returning uptime_origin_at,discarded_through_seq,discarded_log_through_seq into session_origin,sample_watermark,log_watermark;
 -- Known previous sessions cannot supersede the current boot when delivered late.
 if first_boot and d.last_boot_id is not null then
  perform private.set_alert(d.id,'reboot:'||b::text,true,'New boot session observed; reboot timing is inferred from receipt','info');
  update private.alert_state set breached_since=null,last_sample_at=null where rule_id in(select id from public.alert_rules where device_id=d.id);
  delete from private.connectivity_state where device_id=d.id;
 end if;
 if d.last_boot_id is null or first_boot then d.last_boot_id:=b;end if;
 select * into latest_row from public.device_latest where device_id=d.id;
 -- Validate identities even for rows that retention or deduplication will skip.
 if exists(select 1 from jsonb_array_elements(p_batch->'samples') j where j->>'seq' is null or j->>'uptime_s' is null) then
  raise exception 'missing sample identity';
 end if;
 -- RETURNING contains only newly inserted rows, including when a batch contains
 -- repeated identities. Preserve input precedence by uptime, sequence, ordinal.
 with inserted as (
  insert into public.metric_samples(device_id,boot_id,seq,observed_at,received_at,effective_at,uptime_s,cpu_pct,load1,mem_total_kb,mem_available_kb,mem_free_kb,cached_kb,slab_kb,sreclaimable_kb,sunreclaim_kb,temp_c,rx_bytes_delta,tx_bytes_delta,elapsed_s,detail,interfaces)
  select d.id,b,(j->>'seq')::bigint,(j->>'observed_at')::timestamptz,now(),case when (p_batch->>'clock_synced')::bool and (j->>'observed_at')::timestamptz between now()-interval '3 days' and now()+interval '5 minutes' then (j->>'observed_at')::timestamptz else least(now(),session_origin+make_interval(secs=>(j->>'uptime_s')::float8)) end,(j->>'uptime_s')::float8,(j->>'cpu_pct')::float8,(j->>'load1')::float8,(j->>'mem_total_kb')::bigint,(j->>'mem_available_kb')::bigint,(j->>'mem_free_kb')::bigint,(j->>'cached_kb')::bigint,(j->>'slab_kb')::bigint,(j->>'sreclaimable_kb')::bigint,(j->>'sunreclaim_kb')::bigint,(j->>'temp_c')::float8,(j->>'rx_bytes_delta')::bigint,(j->>'tx_bytes_delta')::bigint,(j->>'elapsed_s')::float8,case when not low_storage then private.compact_sample_detail(j) end,j->'interfaces'
  from jsonb_array_elements(p_batch->'samples') with ordinality as input(j,ordinal)
  where (j->>'seq')::bigint>sample_watermark
  order by (j->>'uptime_s')::float8,(j->>'seq')::bigint,ordinal
  on conflict(device_id,boot_id,seq) do nothing returning metric_samples as sample
 )
 select coalesce(array_agg(i.sample order by (i.sample).uptime_s,(i.sample).seq),array[]::public.metric_samples[]) into accepted_samples from inserted i;
 foreach s in array accepted_samples loop
   if s.detail->'meminfo'='{"_from_sample_columns":true}'::jsonb and s.mem_total_kb is not null and s.mem_available_kb is not null and s.mem_free_kb is not null and s.cached_kb is not null and s.slab_kb is not null and s.sreclaimable_kb is not null and s.sunreclaim_kb is not null then
    s.detail:=jsonb_set(s.detail,'{meminfo}',jsonb_build_object(
    'mem_total_kb',s.mem_total_kb,
    'mem_available_kb',s.mem_available_kb,
    'mem_free_kb',s.mem_free_kb,
    'cached_kb',s.cached_kb,
    'slab_kb',s.slab_kb,
    'sreclaimable_kb',s.sreclaimable_kb,
    'sunreclaim_kb',s.sunreclaim_kb
    ));
   end if;
   if b=d.last_boot_id and (latest_row.device_id is null or latest_row.boot_id<>b
      or (s.uptime_s>=latest_row.uptime_s and s.seq>latest_row.seq)) then
    latest_row:=row(d.id,now(),b,s.seq,s.observed_at,s.uptime_s,s.cpu_pct,s.load1,s.mem_total_kb,
      s.mem_available_kb,s.temp_c,s.rx_bytes_delta,s.tx_bytes_delta,s.elapsed_s,
      case when latest_row.boot_id=b then private.merge_detail(latest_row.detail,s.detail) else s.detail end,
      s.interfaces)::public.device_latest;
    latest_changed:=true;
    -- Alerts still see every newer accepted sample, in the original order.
    perform private.evaluate_sample_rules(s,d.config);
   end if;
 end loop;
 perform private.accumulate_batch(accepted_samples);
 if latest_changed then
  insert into public.device_latest as a select (latest_row).*
  on conflict(device_id) do update set received_at=excluded.received_at,boot_id=excluded.boot_id,
   seq=excluded.seq,observed_at=excluded.observed_at,uptime_s=excluded.uptime_s,cpu_pct=excluded.cpu_pct,
   load1=excluded.load1,mem_total_kb=excluded.mem_total_kb,mem_available_kb=excluded.mem_available_kb,
   temp_c=excluded.temp_c,rx_bytes_delta=excluded.rx_bytes_delta,tx_bytes_delta=excluded.tx_bytes_delta,
   elapsed_s=excluded.elapsed_s,detail=excluded.detail,interfaces=excluded.interfaces
  where a.boot_id<>excluded.boot_id or (excluded.uptime_s>=a.uptime_s and excluded.seq>a.seq);
 end if;
 -- Log insert is also set-based. Duplicate identities preserve first input
 -- precedence; alerts inspect only the rows that actually entered storage.
 for log_row in
  with inserted as (
   insert into public.system_logs(device_id,boot_id,seq,observed_at,uptime_s,severity,service,message,count,first_at,last_at)
   select d.id,b,(j->>'seq')::bigint,(j->>'observed_at')::timestamptz,(j->>'uptime_s')::float8,(j->>'severity')::smallint,j->>'service',j->>'message',(j->>'count')::int,(j->>'first_at')::timestamptz,(j->>'last_at')::timestamptz
   from jsonb_array_elements(case when low_storage then '[]'::jsonb else p_batch->'logs' end) with ordinality as input(j,ordinal)
   where (j->>'seq') is null or (j->>'seq')::bigint>log_watermark
   order by ordinal
   on conflict(device_id,boot_id,seq) do nothing returning *
  )
  select i.* from inserted i
  order by (select min(ordinal) from jsonb_array_elements(p_batch->'logs') with ordinality as input(j,ordinal) where (j->>'seq')::bigint=i.seq)
 loop
   if log_row.message ~* '(out of memory|oom-kill|invoked oom-killer|page allocation failure)' then
    perform private.set_alert(d.id,'oom:'||b::text,true,'Kernel reported an out-of-memory or allocation failure event','critical');
   end if;
   if (coalesce(log_row.service,'')||' '||coalesce(log_row.message,'')) ~* 'ath11k.*(crash|restart|failed to start)' then
    perform private.set_alert(d.id,'ath11k:'||b::text,true,'ath11k reported a crash, restart or start failure','critical');
   end if;
 end loop;
 if p_batch ? 'diagnostics' and p_batch->'diagnostics'<>'null'::jsonb then
  diag_request_id:=p_batch#>>'{diagnostics,request_id}';
  if low_storage then
   diag_accepted:=false;diag_reason:='storage_budget';
  elsif not coalesce((d.config->>'diagnostics_enabled')::bool,false) then
   diag_accepted:=false;diag_reason:='cloud_diagnostics_disabled';
  else
   insert into public.diagnostics(device_id,boot_id,payload) values(d.id,b,p_batch->'diagnostics');
   diag_accepted:=true;diag_reason:='stored';
  end if;
 end if;
 -- The device lock serializes retries; publish the final receipt once, in
 -- this same transaction, rather than insert a placeholder and update it.
 insert into private.ingest_batches(device_id,batch_id,payload_hash,diagnostics_accepted,diagnostics_request_id,diagnostics_reason)
 values(d.id,bid,md5(p_batch::text),diag_accepted,diag_request_id,diag_reason);
 update public.devices set last_seen_at=now(),last_boot_id=d.last_boot_id,
 dropped_samples=dropped_samples+coalesce((p_batch->>'dropped_samples')::bigint,0),
 dropped_logs=dropped_logs+case when low_storage then jsonb_array_length(p_batch->'logs') else 0 end,
 storage_degraded_at=case when low_storage then now() else storage_degraded_at end where id=d.id;
 return jsonb_build_object('accepted',true,'duplicate',false,'config',d.config,'storage_degraded',low_storage,'diagnostics_accepted',diag_accepted,'diagnostics_request_id',diag_request_id,'diagnostics_reason',diag_reason);
end $$;

create or replace function public.historical_snapshot(p_device_id uuid,p_from timestamptz,p_to timestamptz)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare anchor public.metric_samples;merged jsonb;
begin
 if not exists(select 1 from public.devices d where d.id=p_device_id and d.owner_id=auth.uid())
 then raise exception 'device not owned' using errcode='42501';end if;
 if p_from is null or p_to is null or p_to<=p_from or p_to-p_from>interval '400 days'
 then raise exception 'invalid history range' using errcode='22023';end if;
 select * into anchor from public.metric_samples s where s.device_id=p_device_id
  and s.effective_at>=p_from and s.effective_at<p_to
 order by s.effective_at desc,s.seq desc,s.boot_id desc limit 1;
 if not found then return null;end if;
 select coalesce(jsonb_object_agg(k,case when k='meminfo' and v='{"_from_sample_columns":true}'::jsonb and memory_values is not null then memory_values else v end),'{}'::jsonb) into merged
 from (select distinct on (j.key) j.key k,j.value v,
  case when j.key='meminfo' and j.value='{"_from_sample_columns":true}'::jsonb and s.mem_total_kb is not null and s.mem_available_kb is not null and s.mem_free_kb is not null and s.cached_kb is not null and s.slab_kb is not null and s.sreclaimable_kb is not null and s.sunreclaim_kb is not null then jsonb_build_object(
    'mem_total_kb',s.mem_total_kb,
    'mem_available_kb',s.mem_available_kb,
    'mem_free_kb',s.mem_free_kb,
    'cached_kb',s.cached_kb,
    'slab_kb',s.slab_kb,
    'sreclaimable_kb',s.sreclaimable_kb,
    'sunreclaim_kb',s.sunreclaim_kb
  ) end as memory_values
  from public.metric_samples s
  cross join lateral jsonb_each(case when jsonb_typeof(s.detail)='object' then s.detail else '{}'::jsonb end) j
  where s.device_id=p_device_id and s.boot_id=anchor.boot_id
    and s.effective_at>=greatest(p_from,anchor.effective_at-interval '2 hours')
    and s.effective_at<=anchor.effective_at and s.seq<=anchor.seq and s.uptime_s<=anchor.uptime_s
  order by j.key,s.uptime_s desc,s.seq desc,s.effective_at desc) fragments;
 return to_jsonb(anchor)||jsonb_build_object('detail',merged);
end $$;
revoke execute on function public.historical_snapshot(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.historical_snapshot(uuid,timestamptz,timestamptz) to authenticated;
