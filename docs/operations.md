# Operations, recovery and maintenance

## Routine checks

In LuCI check last successful upload, upload error code, queue/dropped counts, clock sync and agent RSS/CPU status. In the dashboard check latest receipt time and unsupported capabilities. In Supabase inspect maintenance job success, database/Storage bytes and Realtime/egress usage. A green Worker health endpoint proves only that the HTTP handler can respond.

For a read-only router check over your LAN:

```sh
ubus call nicx.telemetry status
/etc/init.d/nicx-telemetry status
du -sk /tmp/nicx-telemetry
logread -e nicx-telemetry
```

Never paste credential files into support tickets. Log exports can still contain personal operational information after redaction.

## Common failures

| Symptom | Check/action |
| --- | --- |
| No data after enrollment | Local enable flag, correct cloud device ID, outbound DNS/HTTPS and token mode600; test connection locally |
| TLS fails just after reboot | Router clock/NTP and CA bundle. Wait for valid time; never disable certificate verification |
| Authentication rejected | Revoked/rotated token. Replace through the write-only local LuCI credential action; old tokens cannot be restored |
| Persistent invalid payload | Agent counts and drops permanently invalid400/413 batches; inspect schema compatibility/version and reported loss, not raw secrets |
|429 | Back off; do not decrease upload interval during rate limiting |
|503 / storage budget | Check Supabase health, successful cron and logical/physical usage. Decrease retention, allow bounded cleanup to catch up |
| No ath11k/PPE values | Review capability report and exact running firmware; no assumed universal ABI |
| Incomplete WAN/client totals | Offload bypass, missing samples, interface reset or unsupported client attribution. Do not disable offloading merely to collect counters |
| Sparse detail absent in old range | Raw detail retention has expired; aggregate history contains only common numeric gauges |
| No Telegram delivery | Owner-bound secrets, bot permission/chat membership, notification attempts and Worker scheduled execution |
| Archive deletion delayed | Worker Cron and Storage API availability; SQL cleanup only queues object deletion |
| UI403 | APP_ORIGIN must match the exact browser origin; usage additionally requires ADMIN_USER_ID |

An endpoint failing ICMP alone is not proof of an ISP outage. Compare gateway, IPv4/IPv6, DNS and upload results. A router offline alert cannot distinguish loss of power from a complete uplink outage without independent evidence. During cloud outages the cloud cannot deliver an immediate alert about itself; a maintenance gap is recorded after recovery.

## Backup and restore

Free Supabase backups/PITR are not assumed. Use the official CLI or PostgreSQL client from a trusted computer to export schema/data and store the export encrypted. Keep database credentials in a local password manager or PostgreSQL service/passfile, not in shell history. Include auth ownership mapping, application tables, migration history and private configuration; export Storage files separately through the Storage API. Store a router sysupgrade backup and its firmware/kernel/package signing information separately.

An application-only dump does not fully restore Supabase Auth and Storage service state. Follow Supabase's current backup/restore documentation for those managed schemas and object files. Restore first into a separate project, apply migrations in order, validate RLS with two test users and check object policies/cron before changing the Worker URL/secrets. Rotate device credentials if backups may have been exposed. Do not overwrite the production project as a restore experiment.

## Upgrade

This intermediate native V2 package is not an automatic V1 upgrade. Do not install it before the coordinated release and same-device cutover have been approved. Back up the existing router configuration, original signed packages and coherent application/database state; keep credentials and backups private.

If the retained configuration has `protocol_version '1'`, a missing marker or another unsupported value, the native service refuses to start. Keep telemetry disabled. In the approved cutover window, establish fresh settings from the matching packaged V2 defaults (explicit `protocol_version '2'` and `enabled '0'`); changing only the protocol marker on the old configuration is not a supported conversion. Do not reuse old credentials, salts or settings. Configure the approved V2 endpoint and bind the original device UUID and owner using the freshly issued V2 credential. Do not create a second device or delete retained history. Verify the approved binding and readiness checks before enabling telemetry. If the approved V2 backend or credentials are not ready, leave telemetry disabled. Networking is unaffected.

For ordinary V2 updates, use matching signed packages and the approved V2 release procedure. Retain coherent backups; restoring a Worker alone does not restore the database or router. Emergency recovery is separately authorized restoration of the original coherent application, database, package and configuration state, not an automatic reverse migration.

## Removal

Disable or stop only nicx-telemetry locally. Do not apply V2 removal to the installed V1 system or delete the original device to repair an upgrade. Before an approved V2 cutover, reconcile the legacy storage-deletion and notification queues and retire their old producers and consumers; do not rely on a V2 Worker to drain V1 obligations. For intentional V2 removal, preserve needed history and use the reviewed V2 lifecycle controls with explicit confirmation, then uninstall the monitoring packages. Do not delete unrelated configuration or networking packages.

If an archive upload succeeds but its database registration response is lost, the service reads back its exact object path. A matching pointer confirms success; an unavailable or different result remains unconfirmed. It never queues a potentially referenced archive for deletion. This can leave an unreferenced object after an uncertain registration failure. Storage usage includes those objects. For manual reconciliation, pause archive creation, inspect older bucket objects against current diagnostic pointers, and remove only confirmed unreferenced objects. Never infer that an object is orphaned solely from a timeout.

Disabling monitoring never requires changing routing, DNS, offloading, ISP settings or firewall ports.
