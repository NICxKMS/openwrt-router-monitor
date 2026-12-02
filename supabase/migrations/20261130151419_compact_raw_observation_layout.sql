-- Lossless versioned storage codecs for common fixed-shape raw observations.
-- The readable API and billing representation remain unchanged.
create function public.unpack_cpu_modes(p_cpu jsonb) returns jsonb
language sql immutable security invoker set search_path=pg_catalog as $$
 select case when jsonb_typeof(p_cpu->'modes')='array' then
  case when jsonb_array_length(p_cpu->'modes')=11 and p_cpu#>'{modes,0}'='"m1"'::jsonb
   then jsonb_set(p_cpu,'{modes}',jsonb_build_object('user',p_cpu->'modes'->1,'nice',p_cpu->'modes'->2,'system',p_cpu->'modes'->3,'idle',p_cpu->'modes'->4,'iowait',p_cpu->'modes'->5,'irq',p_cpu->'modes'->6,'softirq',p_cpu->'modes'->7,'steal',p_cpu->'modes'->8,'guest',p_cpu->'modes'->9,'guest_nice',p_cpu->'modes'->10))
   else p_cpu end else p_cpu end
$$;
create function public.unpack_sample_interfaces(p_interfaces jsonb) returns jsonb
language sql immutable security invoker set search_path=pg_catalog as $$
 select case when jsonb_typeof(p_interfaces)='array' then
  (select coalesce(jsonb_agg(case when jsonb_typeof(j)='array' then
    case when jsonb_array_length(j)=9 and j->0='"i1"'::jsonb
      then jsonb_build_object('name',j->1,'role',j->2,'rx_bytes',j->3,'tx_bytes',j->4,'rx_delta',j->5,'tx_delta',j->6,'elapsed_s',j->7,'reset',j->8) else j end else j end order by ord),'[]'::jsonb)
   from jsonb_array_elements(p_interfaces) with ordinality t(j,ord))
  else p_interfaces end
$$;
revoke execute on function public.unpack_cpu_modes(jsonb),public.unpack_sample_interfaces(jsonb) from public,anon;
grant execute on function public.unpack_cpu_modes(jsonb),public.unpack_sample_interfaces(jsonb) to authenticated,service_role;

create function private.pack_raw_detail(p_sample jsonb) returns jsonb
language sql immutable set search_path=pg_catalog,private as $$
 with input as materialized (select private.compact_sample_detail(p_sample) d),
 modes as (select d,d#>'{cpu,modes}' m from input)
 select case when jsonb_typeof(m)='object' and m=jsonb_build_object('user',m->'user','nice',m->'nice','system',m->'system','idle',m->'idle','iowait',m->'iowait','irq',m->'irq','softirq',m->'softirq','steal',m->'steal','guest',m->'guest','guest_nice',m->'guest_nice')
 then jsonb_set(d,'{cpu,modes}',jsonb_build_array('m1',m->'user',m->'nice',m->'system',m->'idle',m->'iowait',m->'irq',m->'softirq',m->'steal',m->'guest',m->'guest_nice')) else d end from modes
$$;
create function private.pack_raw_interfaces(p_interfaces jsonb) returns jsonb
language sql immutable set search_path=pg_catalog as $$
 select case when jsonb_typeof(p_interfaces)='array' then
  (select coalesce(jsonb_agg(case when jsonb_typeof(j)='object' and j=jsonb_build_object('name',j->'name','role',j->'role','rx_bytes',j->'rx_bytes','tx_bytes',j->'tx_bytes','rx_delta',j->'rx_delta','tx_delta',j->'tx_delta','elapsed_s',j->'elapsed_s','reset',j->'reset')
    then jsonb_build_array('i1',j->'name',j->'role',j->'rx_bytes',j->'tx_bytes',j->'rx_delta',j->'tx_delta',j->'elapsed_s',j->'reset') else j end order by ord),'[]'::jsonb)
   from jsonb_array_elements(p_interfaces) with ordinality t(j,ord))
  else p_interfaces end
$$;
revoke execute on function private.pack_raw_detail(jsonb),private.pack_raw_interfaces(jsonb) from public,anon,authenticated;

create or replace function private.accumulate_billing(p_samples public.metric_samples[]) returns void
language sql set search_path=pg_catalog,public,private as $$
 insert into public.bandwidth_buckets as a(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s,uncertain_intervals)
 with observations as (
  select s.device_id,s.effective_at as finish,i->>'role' as role,i->>'name' as interface_name,
   case when coalesce((i->>'reset')::bool,false) then null else (i->>'rx_delta')::numeric end rx,
   case when coalesce((i->>'reset')::bool,false) then null else (i->>'tx_delta')::numeric end tx,
   case when not coalesce((i->>'reset')::bool,false) then (i->>'elapsed_s')::float8 end elapsed
  from unnest(p_samples) s cross join lateral jsonb_array_elements(coalesce(public.unpack_sample_interfaces(s.interfaces),'[]')) i
  where i->>'role' in ('wan','usbwan') and length(i->>'name') between 1 and 32
 ), intervals as (
  select *,case when elapsed>0 and elapsed<=900 then finish-make_interval(secs=>elapsed) else finish end as start_at
  from observations
 ), parts as (
  select o.*,b.bucket,
   case when elapsed>0 and elapsed<=900 then
     case when start_at>=b.bucket then 0 else least(1,extract(epoch from b.bucket-start_at)::numeric/elapsed::numeric) end else 0 end lo,
   case when elapsed>0 and elapsed<=900 then
     case when finish<=b.bucket+interval '15 minutes' then 1 else least(1,extract(epoch from b.bucket+interval '15 minutes'-start_at)::numeric/elapsed::numeric) end else 1 end hi,
   (elapsed is null or elapsed<=0 or elapsed>900 or rx is null or tx is null
    or date_bin('15 minutes',start_at,'2000-01-01 UTC'::timestamptz)
       <>date_bin('15 minutes',greatest(start_at,finish-interval '1 microsecond'),'2000-01-01 UTC'::timestamptz)) as uncertain
  from intervals o cross join lateral generate_series(
   date_bin('15 minutes',start_at,'2000-01-01 UTC'::timestamptz),
   date_bin('15 minutes',greatest(start_at,finish-interval '1 microsecond'),'2000-01-01 UTC'::timestamptz),
   interval '15 minutes') as b(bucket)
 )
 select device_id,bucket,role,interface_name,sum(floor(rx*hi)-floor(rx*lo)),sum(floor(tx*hi)-floor(tx*lo)),
  sum(case when elapsed>0 and elapsed<=900 and (rx is not null or tx is not null)
      then (hi-lo)::float8*elapsed end),count(*) filter(where uncertain)
 from parts group by 1,2,3,4 order by 1,2,3,4
 on conflict(device_id,bucket,role,interface_name) do update set
 rx_bytes=case when a.rx_bytes is null and excluded.rx_bytes is null then null else coalesce(a.rx_bytes,0)+coalesce(excluded.rx_bytes,0) end,
 tx_bytes=case when a.tx_bytes is null and excluded.tx_bytes is null then null else coalesce(a.tx_bytes,0)+coalesce(excluded.tx_bytes,0) end,
 coverage_s=case when a.coverage_s is null and excluded.coverage_s is null then null else coalesce(a.coverage_s,0)+coalesce(excluded.coverage_s,0) end,
 uncertain_intervals=a.uncertain_intervals+excluded.uncertain_intervals
$$;
revoke execute on function private.accumulate_billing(public.metric_samples[]) from public,anon,authenticated;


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
  return jsonb_build_object('accepted',true,'duplicate',true,'config',d.config,'diagnostics_accepted',diag_accepted,'diagnostics_request_id',coalesce(diag_request_id,p_batch#>>'{diagnostics,request_id}'),'diagnostics_reason',coalesce(diag_reason,case when diag_accepted=false and diag_request_id is null and coalesce(p_batch->'diagnostics','null'::jsonb)='null'::jsonb then 'no_diagnostics' else 'historical_unknown' end));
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
 if exists(select 1 from jsonb_array_elements(p_batch->'samples') j
   where (jsonb_typeof(j#>'{detail,cpu,modes}')='array' and j#>'{detail,cpu,modes,0}'='"m1"'::jsonb)
   or exists(select 1 from jsonb_array_elements(case when jsonb_typeof(j->'interfaces')='array' then j->'interfaces' else '[]'::jsonb end) i where jsonb_typeof(i)='array' and i->0='"i1"'::jsonb))
 then raise exception 'reserved storage representation' using errcode='22023';end if;
 -- RETURNING contains only newly inserted rows, including when a batch contains
 -- repeated identities. Preserve input precedence by uptime, sequence, ordinal.
 with inserted as (
  insert into public.metric_samples(device_id,boot_id,seq,observed_at,received_at,effective_at,uptime_s,cpu_pct,load1,mem_total_kb,mem_available_kb,mem_free_kb,cached_kb,slab_kb,sreclaimable_kb,sunreclaim_kb,temp_c,rx_bytes_delta,tx_bytes_delta,elapsed_s,detail,interfaces)
  select d.id,b,(j->>'seq')::bigint,(j->>'observed_at')::timestamptz,now(),case when (p_batch->>'clock_synced')::bool and (j->>'observed_at')::timestamptz between now()-interval '3 days' and now()+interval '5 minutes' then (j->>'observed_at')::timestamptz else least(now(),session_origin+make_interval(secs=>(j->>'uptime_s')::float8)) end,(j->>'uptime_s')::float8,(j->>'cpu_pct')::float8,(j->>'load1')::float8,(j->>'mem_total_kb')::bigint,(j->>'mem_available_kb')::bigint,(j->>'mem_free_kb')::bigint,(j->>'cached_kb')::bigint,(j->>'slab_kb')::bigint,(j->>'sreclaimable_kb')::bigint,(j->>'sunreclaim_kb')::bigint,(j->>'temp_c')::float8,(j->>'rx_bytes_delta')::bigint,(j->>'tx_bytes_delta')::bigint,(j->>'elapsed_s')::float8,case when not low_storage then private.pack_raw_detail(j) end,private.pack_raw_interfaces(j->'interfaces')
  from jsonb_array_elements(p_batch->'samples') with ordinality as input(j,ordinal)
  where (j->>'seq')::bigint>sample_watermark
  order by (j->>'uptime_s')::float8,(j->>'seq')::bigint,ordinal
  on conflict(device_id,boot_id,seq) do nothing returning metric_samples as sample
 )
 select coalesce(array_agg(i.sample order by (i.sample).uptime_s,(i.sample).seq),array[]::public.metric_samples[]) into accepted_samples from inserted i;
 foreach s in array accepted_samples loop
   if s.detail#>'{cpu,modes,0}'='"m1"'::jsonb then
    s.detail:=jsonb_set(s.detail,'{cpu}',public.unpack_cpu_modes(s.detail->'cpu'));
   end if;
   s.interfaces:=public.unpack_sample_interfaces(s.interfaces);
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
 values(d.id,bid,md5(p_batch::text),diag_accepted,diag_request_id,nullif(diag_reason,'no_diagnostics'));
 update public.devices set last_seen_at=now(),last_boot_id=d.last_boot_id,
 dropped_samples=dropped_samples+coalesce((p_batch->>'dropped_samples')::bigint,0),
 dropped_logs=dropped_logs+case when low_storage then jsonb_array_length(p_batch->'logs') else 0 end,
 storage_degraded_at=case when low_storage then now() else storage_degraded_at end where id=d.id;
 return jsonb_build_object('accepted',true,'duplicate',false,'config',d.config,'storage_degraded',low_storage,'diagnostics_accepted',diag_accepted,'diagnostics_request_id',diag_request_id,'diagnostics_reason',diag_reason);
end $$;


-- Rank only keys and source identities; fetch payloads for winning observations.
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
 with winners as materialized (
 select distinct on (j.key) j.key,s.seq
 from public.metric_samples s
 cross join lateral jsonb_object_keys(case when jsonb_typeof(s.detail)='object' then s.detail else '{}'::jsonb end) j(key)
 where s.device_id=p_device_id and s.boot_id=anchor.boot_id
 and s.effective_at>=greatest(p_from,anchor.effective_at-interval '2 hours')
 and s.effective_at<=anchor.effective_at and s.seq<=anchor.seq and s.uptime_s<=anchor.uptime_s and j.key<>'cpu_uptime_s'
 order by j.key,s.uptime_s desc,s.seq desc,s.effective_at desc)
 select coalesce(jsonb_object_agg(w.key,case when w.key='meminfo' and s.detail->w.key='{"_from_sample_columns":true}'::jsonb and s.mem_total_kb is not null and s.mem_available_kb is not null and s.mem_free_kb is not null and s.cached_kb is not null and s.slab_kb is not null and s.sreclaimable_kb is not null and s.sunreclaim_kb is not null then jsonb_build_object('mem_total_kb',s.mem_total_kb,'mem_available_kb',s.mem_available_kb,'mem_free_kb',s.mem_free_kb,'cached_kb',s.cached_kb,'slab_kb',s.slab_kb,'sreclaimable_kb',s.sreclaimable_kb,'sunreclaim_kb',s.sunreclaim_kb) when w.key='cpu' then public.unpack_cpu_modes(s.detail->w.key) else s.detail->w.key end),'{}'::jsonb)
  || coalesce(jsonb_object_agg('cpu_uptime_s',s.detail->'cpu_uptime_s') filter(where w.key='cpu' and s.detail ? 'cpu_uptime_s'),'{}'::jsonb) into merged
 from winners w join public.metric_samples s on s.device_id=p_device_id and s.boot_id=anchor.boot_id and s.seq=w.seq;
 return to_jsonb(anchor)||jsonb_build_object('detail',merged,'interfaces',public.unpack_sample_interfaces(anchor.interfaces));
end $$;
revoke execute on function public.historical_snapshot(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.historical_snapshot(uuid,timestamptz,timestamptz) to authenticated;

-- Internal transport codec: expand to the original canonical object BEFORE
-- replay hashing, size checks, validation and transactional ingestion.
create function public.ingest_packed_batch(p_token_hash text,p_batch jsonb) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare decoded jsonb;
begin
 if jsonb_typeof(p_batch->'samples') is distinct from 'array' or octet_length(p_batch::text)>98304 then
  raise exception 'invalid packed batch' using errcode='22023';
 end if;
 if jsonb_array_length(p_batch->'samples')>12 then raise exception 'invalid packed batch' using errcode='22023';end if;
 select coalesce(jsonb_agg(
  case when j#>'{detail,cpu,modes,0}'='"m1"'::jsonb
       then jsonb_set(j,'{detail,cpu}',public.unpack_cpu_modes(j#>'{detail,cpu}')) else j end
  order by ord),'[]'::jsonb) into decoded
 from jsonb_array_elements(p_batch->'samples') with ordinality t(j,ord);
 select coalesce(jsonb_agg(case when j?'interfaces'
  then jsonb_set(j,'{interfaces}',public.unpack_sample_interfaces(j->'interfaces')) else j end
  order by ord),'[]'::jsonb) into decoded
 from jsonb_array_elements(decoded) with ordinality t(j,ord);
 return public.ingest_batch(p_token_hash,jsonb_set(p_batch,'{samples}',decoded));
end $$;
revoke execute on function public.ingest_packed_batch(text,jsonb) from public,anon,authenticated;
grant execute on function public.ingest_packed_batch(text,jsonb) to service_role;
