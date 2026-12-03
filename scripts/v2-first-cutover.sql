-- Read-only local/operator preactivation witness. Not an API, signing or activation authority.
-- $1 device UUID, $2 owner UUID, $3 archive UUID, $4 exact frozen_at,
-- $5 manifest byte length, $6 manifest SHA256. All are trusted typed values
-- from the independently validated offline import, never from the router.
-- First stage requires exactly one revoked credential at revision1; rotation
-- occurs only after separate owner authorization. No router receipt required.
with expected as (
 select $1::uuid as device_id,$2::uuid as owner_id,$3::uuid as archive_id,
        $4::timestamptz as frozen_at,$5::integer as manifest_bytes,$6::text as manifest_sha256
), counts as (
 select (select count(*) from monitor_v2.alert_incidents) as alert_incidents,
        (select count(*) from monitor_v2.alert_rules) as alert_rules,
        (select count(*) from monitor_v2.batch_fences) as batch_fences,
        (select count(*) from monitor_v2.billing_policies) as billing_policies,
        (select count(*) from monitor_v2.boot_anchors) as boot_anchors,
        (select count(*) from monitor_v2.client_names) as client_names,
        (select count(*) from monitor_v2.collector_latest) as collector_latest,
        (select count(*) from monitor_v2.credentials) as credentials,
        (select count(*) from monitor_v2.device_erase_intents) as device_erase_intents,
        (select count(*) from monitor_v2.device_live) as device_live,
        (select count(*) from monitor_v2.device_successors) as device_successors,
        (select count(*) from monitor_v2.devices) as devices,
        (select count(*) from monitor_v2.diagnostic_requests) as diagnostic_requests,
        (select count(*) from monitor_v2.enrollment_codes) as enrollment_codes,
        (select count(*) from monitor_v2.legacy_archives) as legacy_archives,
        (select count(*) from monitor_v2.maintenance_cursor) as maintenance_cursor,
        (select count(*) from monitor_v2.metric_rollups) as metric_rollups,
        (select count(*) from monitor_v2.notification_enabled) as notification_enabled,
        (select count(*) from monitor_v2.notification_outbox) as notification_outbox,
        (select count(*) from monitor_v2.observation_blocks) as observation_blocks,
        (select count(*) from monitor_v2.observations) as observations,
        (select count(*) from monitor_v2.probe_alert_state) as probe_alert_state,
        (select count(*) from monitor_v2.producers) as producers,
        (select count(*) from monitor_v2.receipts) as receipts,
        (select count(*) from monitor_v2.registration_challenges) as registration_challenges,
        (select count(*) from monitor_v2.retired_without_successor) as retired_without_successor,
        (select count(*) from monitor_v2.storage_health) as storage_health,
        (select count(*) from monitor_v2.stream_watermarks) as stream_watermarks,
        (select count(*) from monitor_v2.structural_latest) as structural_latest,
        (select count(*) from monitor_v2.structural_versions) as structural_versions,
        (select count(*) from monitor_v2.traffic_boundary) as traffic_boundary,
        (select count(*) from monitor_v2.traffic_bucket_sets) as traffic_bucket_sets,
        (select count(*) from monitor_v2.traffic_intervals) as traffic_intervals,
        (select count(*) from monitor_v2.traffic_scope_catalog) as traffic_scope_catalog,
        (select count(*) from monitor_v2.traffic_unallocated) as traffic_unallocated
), facts as (
 select
  e.device_id,e.owner_id,e.archive_id,
  to_char(e.frozen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as frozen_at,
  e.manifest_bytes,e.manifest_sha256,
  coalesce(d.id=e.device_id and d.owner_id=e.owner_id and u.id=e.owner_id,false) as identity_matches,
  coalesce(a.v2_device_id=e.device_id and a.source_device_id=e.device_id and a.owner_id=e.owner_id
      and a.archive_id=e.archive_id and a.frozen_at=e.frozen_at and a.manifest_bytes=e.manifest_bytes
      and a.manifest_sha256=e.manifest_sha256,false) as archive_matches,
  coalesce(c.revoked and c.credential_revision=1,false) as staged_revoked,
  coalesce(not c.revoked and c.credential_revision=2,false) as newly_bound,
  (k.devices=1 and k.credentials=1 and k.legacy_archives=1 and k.storage_health=1 and k.maintenance_cursor=1) as exact_single_device,
  (k.alert_incidents=0 and k.alert_rules=0 and k.batch_fences=0 and k.billing_policies=0 and k.boot_anchors=0 and k.client_names=0 and k.collector_latest=0 and k.device_erase_intents=0 and k.device_live=0 and k.device_successors=0 and k.diagnostic_requests=0 and k.enrollment_codes=0 and k.metric_rollups=0 and k.notification_enabled=0 and k.notification_outbox=0 and k.observation_blocks=0 and k.observations=0 and k.probe_alert_state=0 and k.producers=0 and k.receipts=0 and k.registration_challenges=0 and k.retired_without_successor=0 and k.stream_watermarks=0 and k.structural_latest=0 and k.structural_versions=0 and k.traffic_boundary=0 and k.traffic_bucket_sets=0 and k.traffic_intervals=0 and k.traffic_scope_catalog=0 and k.traffic_unallocated=0) as no_prior_v2_state
 from expected e cross join counts k
 left join monitor_v2.devices d on d.id=e.device_id
 left join auth.users u on u.id=e.owner_id
 left join monitor_v2.credentials c on c.device_id=d.id
 left join monitor_v2.legacy_archives a on a.v2_device_id=d.id
)
select *, identity_matches and archive_matches and exact_single_device and no_prior_v2_state and staged_revoked as staged_ready,
 identity_matches and archive_matches and exact_single_device and no_prior_v2_state and newly_bound as bound_before_registration
from facts;
