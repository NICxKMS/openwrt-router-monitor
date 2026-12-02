-- Bounded per-device reclamation; serialize against ingestion using the same
-- credential row lock. Keep anchors and producer identities until deletion of
-- the device. Traffic intervals remain independent of raw sample lifetime.
create function monitor_v2.reclaim(p_device uuid,p_limit integer default 1000) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare ts timestamptz:=statement_timestamp(); cores integer; events integer; blocks integer; receipts integer; items integer;
begin
 if p_limit is null or p_limit not between 1 and 5000 then raise exception 'invalid reclaim limit';end if;
 perform 1 from monitor_v2.credentials where device_id=p_device for update;
 if not found then raise exception 'unknown device';end if;
 with victims as (
  select device_id,boot_id,producer_id,stream,seq from monitor_v2.sample_core
  where device_id=p_device and received_at<ts-interval '3 days'
  order by received_at,boot_id,producer_id,stream,seq limit p_limit
 )
 delete from monitor_v2.sample_core s using victims v where (s.device_id,s.boot_id,s.producer_id,s.stream,s.seq)=(v.device_id,v.boot_id,v.producer_id,v.stream,v.seq);
 get diagnostics cores=row_count;
 with victims as (
  select device_id,boot_id,producer_id,stream,seq from monitor_v2.collector_events
  where device_id=p_device and received_at<ts-interval '3 days'
  order by received_at,boot_id,producer_id,stream,seq limit p_limit
 )
 delete from monitor_v2.collector_events s using victims v where (s.device_id,s.boot_id,s.producer_id,s.stream,s.seq)=(v.device_id,v.boot_id,v.producer_id,v.stream,v.seq);
 get diagnostics events=row_count;
 with victims as (
  select b.device_id,b.boot_id,b.producer_id,b.batch_id from monitor_v2.observation_blocks b
  join monitor_v2.receipts r using(device_id,boot_id,producer_id,batch_id)
  where b.device_id=p_device and r.received_at<ts-interval '3 days'
  and not exists(select 1 from monitor_v2.sample_core s where (s.device_id,s.boot_id,s.producer_id,s.block_id)=(b.device_id,b.boot_id,b.producer_id,b.batch_id))
  and not exists(select 1 from monitor_v2.collector_events e where (e.device_id,e.boot_id,e.producer_id,e.block_id)=(b.device_id,b.boot_id,b.producer_id,b.batch_id))
  order by r.received_at,b.batch_id limit p_limit
 )
 delete from monitor_v2.observation_blocks b using victims v where (b.device_id,b.boot_id,b.producer_id,b.batch_id)=(v.device_id,v.boot_id,v.producer_id,v.batch_id);
 get diagnostics blocks=row_count;
 with victims as (
  select r.device_id,r.batch_id from monitor_v2.receipts r
  where r.device_id=p_device and r.received_at<ts-interval '8 days'
  and not exists(select 1 from monitor_v2.observation_blocks b where (b.device_id,b.boot_id,b.producer_id,b.batch_id)=(r.device_id,r.boot_id,r.producer_id,r.batch_id))
  order by r.received_at,r.batch_id limit p_limit
 )
 delete from monitor_v2.receipts r using victims v where (r.device_id,r.batch_id)=(v.device_id,v.batch_id);
 get diagnostics receipts=row_count;
 -- Advance an explicit monotonic per-stream identity floor before freeing
 -- old fingerprints. This may reject a delayed lower sequence even if its
 -- claimed time is newer; it can never reopen an already pruned identity.
 with victims as materialized (
  select i.device_id,i.boot_id,i.producer_id,i.stream,i.seq
  from monitor_v2.item_receipts i join monitor_v2.boot_anchors a using(device_id,boot_id)
  where i.device_id=p_device and a.estimated_boot_at+i.source_ms*interval '1 millisecond'<ts-interval '8 days'
  and not exists(select 1 from monitor_v2.sample_core s where (s.device_id,s.boot_id,s.producer_id,s.stream,s.seq)=(i.device_id,i.boot_id,i.producer_id,i.stream,i.seq))
  and not exists(select 1 from monitor_v2.collector_events e where (e.device_id,e.boot_id,e.producer_id,e.stream,e.seq)=(i.device_id,i.boot_id,i.producer_id,i.stream,i.seq))
  order by i.source_ms,i.boot_id,i.producer_id,i.stream,i.seq limit p_limit
 ), floors as (
  insert into monitor_v2.stream_watermarks(device_id,boot_id,producer_id,stream,pruned_seq)
  select device_id,boot_id,producer_id,stream,max(seq) from victims group by 1,2,3,4
  on conflict(device_id,boot_id,producer_id,stream) do update
  set pruned_seq=greatest(stream_watermarks.pruned_seq,excluded.pruned_seq)
  returning device_id,boot_id,producer_id,stream
 )
 delete from monitor_v2.item_receipts i using victims v,floors f
 where (i.device_id,i.boot_id,i.producer_id,i.stream,i.seq)=(v.device_id,v.boot_id,v.producer_id,v.stream,v.seq)
 and (f.device_id,f.boot_id,f.producer_id,f.stream)=(v.device_id,v.boot_id,v.producer_id,v.stream);
 get diagnostics items=row_count;
 return jsonb_build_object('core',cores,'events',events,'blocks',blocks,'receipts',receipts,'item_receipts',items);
end $$;
revoke execute on function monitor_v2.reclaim(uuid,integer) from public,anon,authenticated;
grant execute on function monitor_v2.reclaim(uuid,integer) to service_role;
