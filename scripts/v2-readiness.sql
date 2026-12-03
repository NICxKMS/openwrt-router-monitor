-- PROPOSAL only: read-only operator evidence, not an API or authorization.
-- Expected exact installed identities supplied as a typed JSON array;
-- the caller validates nonempty unique device IDs and exact field types.
with expected as (
 select * from jsonb_to_recordset($1::jsonb)
  as e(device_id uuid,version text,source_commit text,build_id text)
),
targets as (
 select device_id from expected
 union
 select device_id from monitor_v2.credentials where not revoked
)
select t.device_id,
       e.device_id is not null as expected,
       d.id is not null as device_exists,
       c.device_id is not null as credential_exists,
       coalesce(not c.revoked,false) as credential_active,
       p.id::text as active_producer_key,
       i.payload->>'agent_version' as version,
       i.payload->>'source_commit' as source_commit,
       i.payload->>'build_id' as build_id,
       coalesce(l.last_active_receipt_at between greatest(l.registered_at,statement_timestamp()-interval '10 minutes') and statement_timestamp(),false) as recent_active_receipt,
       coalesce(w.receipt_id is not null,false) as fresh_stored_core,
       w.clock_quality,
       coalesce(e.device_id is not null and not c.revoked and p.id is not null and
         i.payload->>'agent_version' ~ '^[A-Za-z0-9_.+~-]{1,80}$' and
         i.payload->>'source_commit' ~ '^[a-f0-9]{40}$' and
         i.payload->>'build_id' ~ '^[a-f0-9]{32}$' and
         i.payload->>'agent_version'=e.version and
         i.payload->>'source_commit'=e.source_commit and
         i.payload->>'build_id'=e.build_id and
         l.last_active_receipt_at between greatest(l.registered_at,statement_timestamp()-interval '10 minutes') and statement_timestamp() and
         w.receipt_id is not null,false) as candidate_ready
from targets t
left join expected e on e.device_id=t.device_id
left join monitor_v2.devices d on d.id=t.device_id
left join monitor_v2.credentials c on c.device_id=d.id
left join monitor_v2.device_live l on l.device_id=d.id
left join monitor_v2.producers p on p.id=l.active_producer_key and p.device_id=d.id
left join monitor_v2.structural_latest sl on sl.device_id=d.id and sl.kind='inventory' and sl.producer_key=p.id
left join monitor_v2.structural_versions i on i.device_id=d.id and i.kind='inventory' and i.id=sl.structural_id and i.boot_id=p.boot_id
left join lateral (
 select r.id as receipt_id,o.clock_quality
 from monitor_v2.receipts r
 join monitor_v2.observations o on o.receipt_key=r.id and o.producer_key=p.id
 where r.device_id=d.id and r.producer_key=p.id
   -- publish_live records the actual inventory receipt key as commit_revision.
   -- Require both a receipt and a measurement at/after the current inventory;
   -- a late old-build sample or a pre-inventory receipt cannot qualify.
   and r.id>=sl.commit_revision and o.source_ms>=sl.source_ms
   and r.received_at between greatest(l.registered_at,statement_timestamp()-interval '10 minutes') and statement_timestamp()
   and o.effective_at between statement_timestamp()-interval '10 minutes' and statement_timestamp()+interval '5 minutes'
   and o.status in (1,2)
   and (o.cpu_pct is not null or o.load1 is not null or o.mem_total_kb is not null or o.mem_available_kb is not null
     or o.temp_c is not null or o.rx_bytes_delta is not null or o.tx_bytes_delta is not null)
 order by r.received_at desc,r.id desc,o.stream_id,o.seq
 limit 1
) w on true
order by t.device_id;
