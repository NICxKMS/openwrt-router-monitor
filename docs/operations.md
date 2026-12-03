# V2 operations, recovery and maintenance

This is the target coordinated native V2 release. Until the approved cutover, do not apply these operational steps to the installed V1 system.

## Health and troubleshooting

Run `ubus call nicx.telemetry status` locally to inspect native protocol status, producer ID, pending queue and loss. `last_ack_uptime_ms` is the monotonic acknowledgement time (zero before an acknowledgement); `queue_oldest_age_ms` is the age of the oldest queued item, or null when unknown. Neither is the age of the latest accepted observation: verify that separately in the dashboard or approved database readiness witness. HTTP health proves only that the handler responds. Unknown or stale readings are not zero or fresh readings. A router offline alert cannot prove an ISP outage.

| Symptom | Interpretation and response |
| --- | --- |
| Stale or absent status | Verify exact package/runtime compatibility, disabled/enabled state and current producer; do not reuse old settings. |
| TLS or authentication failure | Verify clock, CA trust, approved endpoint and existing-device credential revision. Never disable TLS verification. |
| Rate limit or storage pressure | Preserve bounded retry/recovery behavior. Review resource and admission evidence; do not increase traffic or treat rejected data as stored. |
| Missing firmware collectors | Check capability and matched firmware ABI; do not enable unsupported driver paths or change network configuration. |
| Notification delay | Verify approved owner-scoped destination, consent and maintenance only in the authorized environment. |
| Historical object cleanup outstanding | Reconcile legacy references and deletion obligations before cutover. A timeout does not prove that an object is unreferenced. |

## Backup, first cutover and recovery

Follow [release policy](releases.md). Preserve the original signed package pair, coherent application/database/configuration backup, ownership mapping and historical artifacts offline. Never paste credential files into support tickets or public logs. Treat operational exports as sensitive even after redaction; keep credentials and exports out of Git and PRs. Managed Auth and Storage require separately reviewed backup/restore handling.

Follow the [fresh native V2 setup and removal guide](router-fresh-setup.md) for the complete packaged settings and consent review. The owner installs the firmware-compatible native APK and LuCI package manually. If retained settings have `protocol_version '1'`, a missing marker or another unsupported value, the native service refuses to start; keep telemetry disabled. Establish fresh settings from the matching packaged V2 defaults (`protocol_version '2'`, `enabled '0'`), not by changing only the old protocol marker. Set the approved V2 endpoint and bind the original device UUID and owner using the newly rotated credential; do not enroll a second device or reuse old credentials or salts. Enable only after the approved binding and readiness checks. If prerequisites are absent, leave telemetry disabled. Retire old ingestion and maintenance in the same authorized transition. No mixed-version runtime, automatic settings conversion, supported in-place reverse migration or independent component activation.

An emergency restore is a separate authorized coherent recovery action. Never infer that rolling back the Worker reverses database changes. Do not delete the device or its telemetry to resolve an upgrade problem. For intentional removal, use the reviewed V2 lifecycle controls with explicit confirmation, after preserving needed history. Credential files under `/etc/nicx-telemetry/` may survive uninstall or sysupgrade; revoke the old credential and preserve any required private rollback backup before removing the retained local credential files. Disabling monitoring does not require changing routing, DNS, offload or firewall settings.

Historical V1 design and prior measurements are preserved at Git commit `6af0490758eff5f786550f6dbb7bdbb3aa001006`, path `docs/operations.md`. They are regression context, not active V2 operating instructions.
