-- Selected compact prototype reclamation. Run only against compact-runtime.sql.
create function monitor_v2.reclaim(p_device uuid,p_limit integer default 1000) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz:=statement_timestamp(); observations integer; blocks integer; compacted_blocks integer; receipts integer; guards integer; buckets integer; boundary_rows integer; unallocated_days integer; rollups integer; versions integer; requests integer; fences integer;
begin
 if p_limit is null or p_limit not between 1 and 5000 then raise exception 'invalid reclaim limit';end if;
 perform 1 from monitor_v2.credentials where device_id=p_device for update;
 if not found then raise exception 'unknown device';end if;
 -- Advance per-stream floors in the same statement that removes rows.
 -- Exact batch receipts remain for 8d; rebatched pruned items are rejected.
 with aged as materialized (
  select o.producer_key,o.stream_id,o.seq,r.received_at,r.id
  from monitor_v2.receipts r join monitor_v2.observations o on o.receipt_key=r.id
  where r.device_id=p_device and r.received_at<ts-interval '3 days'
  and r.received_at<ts-(case when o.stream_id in (19,20,21) then interval '7 days' else interval '3 days' end)
  order by r.received_at,r.id,o.stream_id,o.seq limit p_limit
 ), over_cap as materialized (
  select o.stream_id,count(*)-case o.stream_id when 19 then 8000 when 20 then 2000 else 50 end as excess_count
  from monitor_v2.producers p join monitor_v2.observations o on o.producer_key=p.id
  where p.device_id=p_device and o.stream_id in (19,20,21)
  group by o.stream_id having count(*)>case o.stream_id when 19 then 8000 when 20 then 2000 else 50 end
 ), excess as (
  select x.* from over_cap c cross join lateral (
   select o.producer_key,o.stream_id,o.seq,r.received_at,r.id
   from monitor_v2.producers p join monitor_v2.observations o on o.producer_key=p.id
   join monitor_v2.receipts r on r.id=o.receipt_key
   where p.device_id=p_device and o.stream_id=c.stream_id
   order by r.received_at,r.id,o.seq limit least(c.excess_count,p_limit)
  ) x
 ), victims as materialized (
  select * from (select * from aged union select * from excess) candidates
  order by received_at,id,stream_id,seq limit p_limit
 ), floors as (
  insert into monitor_v2.stream_watermarks(producer_key,stream_id,pruned_seq)
  select producer_key,stream_id,max(seq) from victims group by 1,2
  on conflict(producer_key,stream_id) do update set pruned_seq=greatest(stream_watermarks.pruned_seq,excluded.pruned_seq)
  returning producer_key,stream_id
 ), deleted as (
  delete from monitor_v2.observations o using victims v,floors f
  where (o.producer_key,o.stream_id,o.seq)=(v.producer_key,v.stream_id,v.seq)
  and (f.producer_key,f.stream_id)=(v.producer_key,v.stream_id)
  returning o.producer_key,o.stream_id,o.seq,o.receipt_key,o.detail_offset
 ), affected as materialized (
  select distinct receipt_key as block_key from deleted where detail_offset is not null
 ), survivors as materialized (
  -- All data-changing CTEs share the original snapshot. Exclude exactly
  -- the rows returned by DELETE rather than assuming its writes are visible.
  select a.block_key,array_agg(distinct o.detail_offset) filter(where o.detail_offset is not null) as offsets,
   coalesce(min(o.effective_at) filter(where o.detail_offset is not null),min(o.effective_at)) as first_at,
   coalesce(max(o.effective_at) filter(where o.detail_offset is not null),max(o.effective_at)) as last_at
  from affected a join monitor_v2.observations o on o.receipt_key=a.block_key
  where not exists(select 1 from deleted d where (d.producer_key,d.stream_id,d.seq)=(o.producer_key,o.stream_id,o.seq))
  group by a.block_key
 ), projections as (
  select b.id,s.first_at,s.last_at,
   (select jsonb_agg(case when (e.ordinal-1)::smallint=any(s.offsets) then e.item else 'null'::jsonb end order by e.ordinal)
    from jsonb_array_elements(b.items) with ordinality e(item,ordinal)) as items
  from survivors s join monitor_v2.observation_blocks b on b.id=s.block_key
 ), compacted as (
  -- Preserve offsets for surviving observations and immutable receipts.
  -- Entirely unreferenced blocks are deleted below instead of rewritten.
  update monitor_v2.observation_blocks b set items=p.items,first_effective_at=p.first_at,last_effective_at=p.last_at
  from projections p where b.id=p.id
  and (b.items,b.first_effective_at,b.last_effective_at) is distinct from (p.items,p.first_at,p.last_at)
  returning b.id
 )
 select (select count(*) from deleted),(select count(*) from compacted) into observations,compacted_blocks;
 with victims as (
  select b.id from monitor_v2.observation_blocks b join monitor_v2.receipts r using(id)
  where r.device_id=p_device
  and not exists(select 1 from monitor_v2.observations o where o.receipt_key=b.id)
  order by r.received_at,r.id limit p_limit
 )
 delete from monitor_v2.observation_blocks b using victims v where b.id=v.id;
 get diagnostics blocks=row_count;
 with victims as (
  select sv.id from monitor_v2.structural_versions sv where sv.device_id=p_device
  and not exists(select 1 from monitor_v2.observations o where o.structural_id=sv.id)
  and not exists(select 1 from monitor_v2.structural_latest l where l.structural_id=sv.id)
  order by sv.id limit p_limit
 )
 delete from monitor_v2.structural_versions sv using victims v where sv.id=v.id;
 get diagnostics versions=row_count;
 with victims as (
  select id from monitor_v2.diagnostic_requests where device_id=p_device and expires_at<ts-interval '9 days'
  order by expires_at limit p_limit
 ) delete from monitor_v2.diagnostic_requests r using victims v where r.device_id=p_device and r.id=v.id;
 get diagnostics requests=row_count;
 with victims as (
  select r.id from monitor_v2.receipts r
  where r.device_id=p_device and r.received_at<ts-interval '8 days'
  and not exists(select 1 from monitor_v2.observation_blocks b where b.id=r.id)
  and not exists(select 1 from monitor_v2.observations o where o.receipt_key=r.id)
  order by r.received_at,r.id limit p_limit
 )
 delete from monitor_v2.receipts r using victims v where r.id=v.id;
 get diagnostics receipts=row_count;
 -- Retain recovery fences longer than the normal receipt/admission window.
 with victims as (
  select batch_id from monitor_v2.batch_fences where device_id=p_device and fenced_at<ts-interval '9 days'
  order by fenced_at,batch_id limit p_limit
 ) delete from monitor_v2.batch_fences f using victims v where f.device_id=p_device and f.batch_id=v.batch_id;
 get diagnostics fences=row_count;
 -- An admitted interval ends no earlier than the immutable anchor + now-8d
 -- cutoff and is at most one hour. Earlier guard rows cannot overlap any
 -- newly admissible interval; exact totals already live in the ledger.
 with victims as (
  select t.device_id,t.boot_id,t.start_ms,t.scope
  from monitor_v2.traffic_intervals t join monitor_v2.boot_anchors a using(device_id,boot_id)
  where t.device_id=p_device and a.estimated_boot_at+t.end_ms*interval '1 millisecond'<ts-interval '8 days 1 hour'
  order by t.boot_id,t.start_ms,t.scope limit p_limit
 )
 delete from monitor_v2.traffic_intervals t using victims v
 where (t.device_id,t.boot_id,t.start_ms,t.scope)=(v.device_id,v.boot_id,v.start_ms,v.scope);
 get diagnostics guards=row_count;
 with victims as (
  select bucket from monitor_v2.traffic_bucket_sets where device_id=p_device and bucket+interval '15 minutes'<ts-interval '400 days'
  order by bucket limit p_limit
 ) delete from monitor_v2.traffic_bucket_sets t using victims v where t.device_id=p_device and t.bucket=v.bucket;
 get diagnostics buckets=row_count;
 with victims as (
  select boot_key,start_ms,duration_ms,start_at,end_at from monitor_v2.traffic_boundary where device_id=p_device and end_at<ts-interval '400 days'
  order by end_at,boot_key,start_ms,duration_ms,start_at limit p_limit
 ) delete from monitor_v2.traffic_boundary t using victims v where t.device_id=p_device and
  (t.boot_key,t.start_ms,t.duration_ms,t.start_at,t.end_at)=(v.boot_key,v.start_ms,v.duration_ms,v.start_at,v.end_at);
 get diagnostics boundary_rows=row_count;
 with victims as (
  select received_day,scope from monitor_v2.traffic_unallocated where device_id=p_device and received_day<(ts at time zone 'UTC')::date-400
  order by received_day,scope limit p_limit
 ) delete from monitor_v2.traffic_unallocated t using victims v where t.device_id=p_device and t.received_day=v.received_day and t.scope=v.scope;
 get diagnostics unallocated_days=row_count;
 with victims as (
  select stream_id,resolution,bucket from monitor_v2.metric_rollups
  where device_id=p_device and monitor_v2.tier_bucket_end(resolution,bucket)<=monitor_v2.tier_cutoff(resolution,ts)
  order by bucket limit p_limit
 )
 delete from monitor_v2.metric_rollups r using victims v where r.device_id=p_device and (r.stream_id,r.resolution,r.bucket)=(v.stream_id,v.resolution,v.bucket);
 get diagnostics rollups=row_count;
 if observations+blocks+rollups+buckets+boundary_rows+unallocated_days>0 then update monitor_v2.device_live set retention_epoch=retention_epoch+1,rollup_epoch=rollup_epoch+case when rollups>0 then 1 else 0 end,state_revision=state_revision+1 where device_id=p_device;end if;
 return jsonb_build_object('observations',observations,'blocks',blocks,'compacted_blocks',compacted_blocks,'receipts',receipts,'traffic_guards',guards,'billing_buckets',buckets,'billing_boundaries',boundary_rows,'unallocated_days',unallocated_days,'rollups',rollups,'structural_versions',versions,'diagnostic_requests',requests,'batch_fences',fences);
end $$;
revoke execute on function monitor_v2.reclaim(uuid,integer) from public,anon,authenticated;
grant execute on function monitor_v2.reclaim(uuid,integer) to service_role;

create table monitor_v2.maintenance_cursor(
 singleton boolean primary key default true check(singleton),
 last_device uuid,
 last_run_at timestamptz,
 gap_started_at timestamptz,
 gap_detected_at timestamptz,
 check((gap_started_at is null)=(gap_detected_at is null)),
 check(gap_detected_at is null or gap_detected_at>gap_started_at)
);
alter table monitor_v2.maintenance_cursor enable row level security;
revoke all on monitor_v2.maintenance_cursor from public,anon,authenticated,service_role;
grant select,update on monitor_v2.maintenance_cursor to service_role;
insert into monitor_v2.maintenance_cursor(singleton) values(true);

-- A resumed scheduler reports the most recent measured cloud gap, not
-- an inferred router/WAN failure. Each selected device gets at most one
-- incident for that gap; do not create a late storm for old gaps.
create function monitor_v2.maintain_cloud_gap(p_device uuid,p_now timestamptz) returns void
language plpgsql security invoker set search_path=pg_catalog as $$
declare started timestamptz; detected timestamptz;
begin
 select gap_started_at,gap_detected_at into started,detected from monitor_v2.maintenance_cursor where singleton;
 if not exists(select 1 from monitor_v2.credentials where device_id=p_device and not revoked) then return;end if;
 -- Resolve the warning on the next successful maintenance for this device.
 update monitor_v2.alert_incidents set resolved_at=p_now
 where device_id=p_device and metric='cloud_gap' and resolved_at is null and opened_at<p_now;
 if started is null or detected>p_now or detected<p_now-interval '15 minutes' then return;end if;
 if not exists(select 1 from monitor_v2.device_live where device_id=p_device and registered_at<=started) then return;end if;
 if exists(select 1 from monitor_v2.alert_incidents where device_id=p_device and metric='cloud_gap' and opened_at=detected) then return;end if;
 insert into monitor_v2.alert_incidents(device_id,metric,opened_at,value)
 values(p_device,'cloud_gap',detected,extract(epoch from detected-started))
 on conflict do nothing;
end $$;
revoke execute on function monitor_v2.maintain_cloud_gap(uuid,timestamptz) from public,anon,authenticated;
grant execute on function monitor_v2.maintain_cloud_gap(uuid,timestamptz) to service_role;

-- Service-only: reclaim one device, evaluate lightweight alert/lease
-- maintenance for up to five distinct devices per invocation. One scheduler
-- and one allocation measurement; rotate the reclaim cursor as before.
-- Skip busy credentials rather than delaying active ingestion or rotation.
create function monitor_v2.maintenance() returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare d uuid; candidate uuid; locked uuid; previous uuid; prior_run timestamptz; ts timestamptz:=statement_timestamp(); allocation bigint; result jsonb:='{}';
begin
 select last_device,last_run_at into previous,prior_run from monitor_v2.maintenance_cursor where singleton for update skip locked;
 if not found then return jsonb_build_object('busy',true);end if;
 -- Five-minute cron plus two minutes of scheduling jitter tolerance.
 if prior_run<ts-interval '7 minutes' then
  update monitor_v2.maintenance_cursor set gap_started_at=prior_run,gap_detected_at=ts where singleton;
 end if;
 select device_id into d from monitor_v2.credentials where previous is null or device_id>previous order by device_id limit 1 for update skip locked;
 if d is null then select device_id into d from monitor_v2.credentials order by device_id limit 1 for update skip locked;end if;
 delete from monitor_v2.enrollment_codes where expires_at<statement_timestamp() and owner_id in (select owner_id from monitor_v2.enrollment_codes where expires_at<statement_timestamp() order by expires_at limit 500);
 if d is not null then
  result:=monitor_v2.reclaim(d,5000);
  perform monitor_v2.maintain_quota_alerts(d,clock_timestamp());
  -- Index-bounded circular scan. Every supported five-device single-owner
  -- installation is checked each cron; larger projects rotate across runs.
  for candidate in
   select device_id from (
    (select device_id,0 as part from monitor_v2.credentials where device_id>=d order by device_id limit 5)
    union all
    (select device_id,1 as part from monitor_v2.credentials where device_id<d order by device_id limit 5)
   ) page order by part,device_id limit 5
  loop
   select device_id into locked from monitor_v2.credentials where device_id=candidate for update skip locked;
   if found then
    perform monitor_v2.maintain_alerts(locked,ts);
    perform monitor_v2.maintain_cloud_gap(locked,ts);
   end if;
  end loop;
 end if;
 select coalesce(sum(pg_total_relation_size(c.oid)),0)::bigint into allocation
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='monitor_v2' and c.relkind='r';
 update monitor_v2.storage_health set allocated_bytes=allocation,measured_at=statement_timestamp() where singleton;
 update monitor_v2.maintenance_cursor set last_device=coalesce(d,previous),last_run_at=statement_timestamp() where singleton;
 return jsonb_build_object('busy',false,'device_id',d,'allocated_bytes',allocation::text,'reclaim',result);
end $$;
revoke execute on function monitor_v2.maintenance() from public,anon,authenticated;
grant execute on function monitor_v2.maintenance() to service_role;


-- On-demand admin-only allocation evidence. Cached V2 relation size
-- is the admission snapshot, not provider metering. Do not report the
-- initial zero sentinel as a measured allocation before maintenance.
create function monitor_v2.resource_usage() returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object(
  'database_bytes',pg_database_size(current_database())::text,
  'v2_allocated_bytes',case when m.last_run_at is not null then h.allocated_bytes::text end,
  'allocation_measured_at',case when m.last_run_at is not null then h.measured_at end,
  'observed_at',statement_timestamp(),
  'last_maintenance_at',m.last_run_at,
  'provider_usage_available',false)
 from monitor_v2.storage_health h cross join monitor_v2.maintenance_cursor m
 where h.singleton and m.singleton
$$;
revoke execute on function monitor_v2.resource_usage() from public,anon,authenticated;
grant execute on function monitor_v2.resource_usage() to service_role;

-- A single bounded overview read, including current producer policy and
-- minimal cloud health. The private cursor is not granted to API roles.
-- SECURITY DEFINER is narrowly scoped to this read with an explicit
-- auth.uid() ownership check; never return scheduler/device internals.
create function monitor_v2.owner_overview(p_device uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare l monitor_v2.device_live%rowtype; m monitor_v2.maintenance_cursor%rowtype;
 policy jsonb; zone jsonb; live jsonb; summary jsonb; ts timestamptz:=statement_timestamp();
begin
 if auth.uid() is null or not exists(select 1 from monitor_v2.devices where id=p_device and owner_id=auth.uid())
 then raise exception 'device not owned' using errcode='42501';end if;
 select * into l from monitor_v2.device_live where device_id=p_device;
 if found then
  -- No extra persisted copy or ingest writes. At most 17 primary-keyed
  -- latest rows, with bounded projections over already retained detail.
  select coalesce(jsonb_object_agg(monitor_v2.stream_name(c.stream_id),jsonb_build_object(
   'revision',c.commit_revision::text,'producer_key',c.producer_key::text,'source_ms',c.source_ms,
   'effective_at',c.effective_at,'clock_quality',c.clock_quality,'status',c.status,'values',c.values_json,
   'interval_start_ms',c.interval_start_ms,'policy_revision',c.policy_revision,
   'selective',case when c.producer_key=l.active_producer_key and c.status in (1,2) then
    case c.stream_id
     when 4 then jsonb_build_object('psi_some_avg10',g.gauge,'psi_full_avg10',g.secondary)
     when 6 then jsonb_build_object('ipv4_latency_ms',g.gauge,'ipv4_reachable',case g.secondary when 100 then true when 0 then false end)
     when 8 then jsonb_build_object('cake_peak_delay_ms',g.gauge,'cake_avg_delay_ms',g.secondary)
     when 17 then jsonb_build_object(
      'queue_allocated_kb',monitor_v2.bounded_count(c.detail->'queue_allocated_kb'),
      'queue_record_count',monitor_v2.bounded_count(c.detail->'queue_record_count'),
      'queue_oldest_age_ms',case when monitor_v2.bounded_count(c.detail->'queue_record_count')>0 then
       monitor_v2.bounded_number(c.detail->'queue_oldest_age_ms',0,10000000000000) end,
      'adaptive_active',case c.detail->'adaptive_active' when '1'::jsonb then true when '0'::jsonb then false end,
      'local_loss_count',monitor_v2.bounded_count(c.detail->'local_loss_count'),
      'skipped_slots',monitor_v2.bounded_count(c.detail->'skipped_slots'),
      'server_rejected_count',monitor_v2.bounded_count(c.detail->'server_rejected_count'))
    end end)), '{}') into summary
  from monitor_v2.collector_latest c
  cross join lateral monitor_v2.rich_history_gauges(c.stream_id,c.status,c.detail) g
  where c.device_id=p_device;
  live:=jsonb_build_object('structure_revision',l.structure_revision::text,'last_active_receipt_at',l.last_active_receipt_at,
   'registered_at',l.registered_at,'active_producer_key',l.active_producer_key::text,'summary',summary);
  select v.payload into policy from monitor_v2.structural_latest s join monitor_v2.structural_versions v on v.id=s.structural_id
  where s.device_id=p_device and s.kind='cadence' and s.producer_key=l.active_producer_key;
  select jsonb_build_object('zone',v.payload->>'zone','producer_key',s.producer_key::text,
    'source_ms',s.source_ms,'effective_at',s.effective_at) into zone
  from monitor_v2.structural_latest s join monitor_v2.structural_versions v on v.id=s.structural_id
  where s.device_id=p_device and s.kind='timezone' and s.producer_key=l.active_producer_key
    and exists(select 1 from pg_timezone_names where name=v.payload->>'zone');
 end if;
 select * into m from monitor_v2.maintenance_cursor where singleton;
 return jsonb_build_object('device_id',p_device,'observed_at',ts,'heartbeat_ms',60000,'live',live,'cadence',policy,'router_timezone',zone,
  'maintenance',jsonb_build_object('last_run_at',m.last_run_at,'gap_started_at',m.gap_started_at,'gap_detected_at',m.gap_detected_at,
   'status',case when m.last_run_at is null then 'never_run' when m.last_run_at>ts then 'clock_uncertain'
     when m.last_run_at<ts-interval '7 minutes' then 'delayed' else 'current' end));
end $$;
revoke execute on function monitor_v2.owner_overview(uuid) from public,anon,service_role;
grant execute on function monitor_v2.owner_overview(uuid) to authenticated;


create function monitor_v2.billing_scope_catalog(p_device uuid,p_after text default null,p_limit integer default 100)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare membership jsonb; rows jsonb; next_scope text; more boolean; ts timestamptz:=statement_timestamp();
begin
 if p_limit is null or p_limit not between 1 and 100 or
   (p_after is not null and p_after!~'^uplink:[0-9a-f]{32}$') then
  raise exception 'invalid scope catalog page' using errcode='22023';end if;
 if not exists(select 1 from monitor_v2.devices where id=p_device) then
  raise exception 'device not owned' using errcode='42501';end if;
 select jsonb_build_object('producer_key',c.producer_key::text,'source_ms',c.source_ms,
  'effective_at',c.effective_at,'scope_ids',c.detail->'uplink_scope_ids') into membership
 from monitor_v2.collector_latest c join monitor_v2.device_live l on l.device_id=c.device_id
 where c.device_id=p_device and c.stream_id=3 and c.producer_key=l.active_producer_key
  and jsonb_typeof(c.detail->'uplink_scope_ids')='array';
 with candidates as materialized (
  select c.scope,c.first_received_at from monitor_v2.traffic_scope_catalog c
  where c.device_id=p_device and (p_after is null or c.scope>p_after)
  order by c.scope limit p_limit+1
 ), page as (
  select c.* from candidates c order by c.scope limit p_limit
 )
 select coalesce(jsonb_agg(jsonb_build_object(
  'scope',c.scope,'first_received_at',c.first_received_at,
  'configured',case when membership is not null then (membership->'scope_ids')?c.scope end,
  'policy_revision',coalesce(p.revision,0)::text,'policy_scope',coalesce(p.scope,'combined'),
  'start_day',coalesce(p.start_day,1),'timezone',coalesce(p.timezone,'Asia/Kolkata'),
  'quota_gb',case when p.scope=c.scope then p.quota_gb end,'policy_effective_at',p.effective_at
 ) order by c.scope),'[]'::jsonb),max(c.scope),(select count(*)>p_limit from candidates)
 into rows,next_scope,more
 from page c left join lateral (
  select b.* from monitor_v2.billing_policies b where b.device_id=p_device
    and b.scope in (c.scope,'combined') and b.effective_at<=ts
  order by (b.scope=c.scope) desc,b.revision desc limit 1
 ) p on true;
 return jsonb_build_object('device_id',p_device,'observed_at',ts,'reported_membership',membership,
   'scopes',rows,'next',case when more then next_scope end,'has_more',more);
end $$;
revoke execute on function monitor_v2.billing_scope_catalog(uuid,text,integer) from public,anon,service_role;
grant execute on function monitor_v2.billing_scope_catalog(uuid,text,integer) to authenticated;
