# HTTP API V2

The target release exposes only /api/v2. Source is authoritative: [Worker routes](../apps/worker/src/v2.ts), [archive routes](../apps/worker/src/v2-archive.ts) and [shared V2 schemas](../packages/shared/src/v2/). Do not use old V1 endpoint examples.

| Function | V2 routes |
| --- | --- |
| Liveness | GET /api/v2/health (not database or producer readiness) |
| Device enrollment | POST /api/v2/enrollment, POST /api/v2/devices/enroll |
| Credential lifecycle | Owner-scoped credential-status, registration-status, rotate and revoke; device credential-check |
| Producer and ingestion | POST /api/v2/registration-challenge, register, telemetry and recover-batch |
| Diagnostics | Owner-scoped diagnostic requests, cancellation and retained results; device diagnostic-poll |
| Usage and billing | Owner-scoped billing-scopes, monthly-usage, daily-usage and billing-policy |
| Admin resource usage | GET /api/v2/usage (administrator only) |
| History and lifecycle | Owner-scoped imported archive, device and history erase controls, with reviewed confirmation and bounds |
| Alerts | Owner-scoped alert rules, acknowledgment and notification configuration |

Dashboard export is an owner-scoped direct Supabase RPC operation, not a separate `/api/v2` route.

All device suffixes above are under the V2 device route where defined in source. Owner management uses the authenticated user session, not the device bearer. New-device enrollment is not the migration path for the existing device: bind the original identity using a freshly rotated credential under [release policy](releases.md). Request and reply validation, exact field names and numerical bounds come from the current source schemas and SQL; this page is a route overview, not a replacement protocol schema.

Historical V1 design and prior measurements are preserved at Git commit `6af0490758eff5f786550f6dbb7bdbb3aa001006`, path `docs/api.md`. They are regression context, not active V2 operating instructions.
