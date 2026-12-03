# Worker operations: on-demand resource and provider usage checks

Native V2 uses one Worker (production and Preview), its existing database and the existing five-minute maintenance schedule. No new meter service, scheduled polling, provider API token, persistent provider secret or paid plan is needed for this procedure. Use the owner's existing authenticated browser sessions. Do not grant ordinary device owners administrative access to provider accounts.

## 1. Read the application allocation snapshot

Only on an authorized, deployed V2 environment, request `GET /api/v2/usage` once with the existing authenticated admin session (Bearer access token for the configured `ADMIN_USER_ID`). Use a trusted authenticated client; never paste tokens into documentation, logs, URLs or screenshots. The endpoint is disabled when V2 is disabled; missing/incorrect admin configuration denies the read. Do not enable V2 just to measure a V1 installation.

| Field | Meaning |
| --- | --- |
| `database_bytes` | Current PostgreSQL database size, exact decimal byte string; includes schemas other than monitor_v2. |
| `v2_allocated_bytes` | Last maintenance measurement of V2 relation allocation (tables, indexes and TOAST), exact decimal byte string; null before the first completed maintenance. |
| `allocation_measured_at`, `last_maintenance_at` | Timestamp of the cached allocation and last completed maintenance, or null. |
| `observed_at` | Time of the on-demand database observation. |
| `provider_usage_available` | False: this response is not provider billing or a disk/WAL/egress/CPU meter. |

This read needs only the existing authentication request and the bounded service RPC. No routine browser polling; take a snapshot before an approved test, after it, or when investigating a resource warning. Preserve exact byte strings. If the cache is missing or over 15 minutes old, investigate maintenance rather than presenting stale allocation as current. The admission snapshot starts ordinary-detail shedding at 160 MiB (167,772,160 bytes), and refuses new ingestion at 320 MiB (335,544,320 bytes), subject to existing exact-replay and accounting rules. It is not an instantaneous physical disk cap or a guarantee against provider restrictions. Ordinary, accounting and control admission pools are charged JSON budgets, not measured egress.

## 2. Read actual Cloudflare usage

Open the existing [Cloudflare dashboard](https://dash.cloudflare.com/), select the correct account, Workers & Pages, the monitor Worker, and its Metrics view. Use the same UTC observation window and deployed version for comparison; distinguish production from Preview, HTTP from scheduled invocations, and account-wide requests from this Worker's requests. If the UI cannot separate versions or triggers, label the figure aggregated/unknown rather than attributing it to V2.

Record actual invocation/request count, CPU-time quantiles and maximum if available, CPU-limit errors (including exceededCpu / Error 1102), memory/resource errors and cron invocation count/failures. Check account-wide daily request usage (UTC day). Metrics and logs have different coverage; report sampled percentiles as sampled, missing maxima as unknown and zero errors only when the relevant time range is covered. Invocation logs may not be retained because observability is disabled in current configuration. Do not enable logging, create a drain, redeploy, change plan, or generate synthetic traffic as part of a read-only check.

As of 2026-12-02, the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) list Free 100,000 requests/day, 10 ms CPU per HTTP/cron invocation, 50 subrequests/invocation, 6 simultaneous outgoing connections and 128 MB per isolate. Provider CPU excludes network waiting; local Node CPU, elapsed time and SQL duration are not that meter. Occasional runtime flexibility is not a budget. The V2-only full scheduled notification fixture uses at most eight external requests; an ordinary ingest uses one atomic DB RPC. Neither proves hosted CPU compliance.

## 3. Read actual Supabase usage

Open [organization Usage](https://supabase.com/dashboard/org/_/usage) in the existing Supabase dashboard. Select the organization(s) and actual billing period containing both the production and Preview projects; record the organization-wide totals and each project's contribution where available. Do not assume that separating projects creates independent organization allowances.

Record database size/fair-use usage, file Storage usage, cached and uncached egress separately (Database/PostgREST, Auth, Storage and other service breakdown where available), and quota/plan restriction state. In each project's database/disk usage view inspect database, WAL and system allocation and total disk usage. Record the displayed units, dates, and aggregation method. A billing-period average may differ from today's database size; a cache hit is not the same as uncached database egress. No new SQL jobs, wide log queries, object download, database writes or secret acquisition are needed.

As of 2026-12-02 the public [billing documentation](https://supabase.com/docs/guides/platform/billing-on-supabase) lists 500 MB database size per Free project and 1 GB file storage. The [database/disk guidance](https://supabase.com/docs/guides/platform/database-size) additionally describes a 2 GB Free disk and organization-level fair-use restrictions based on the combined average daily database size across the billing period; check the actual organization meter rather than treating the per-project figures as additive entitlements. [Egress usage](https://supabase.com/docs/guides/platform/manage-your-usage/egress) lists separate 5 GB uncached and 5 GB cached monthly allowances. Do not add the two egress pools when assessing uncached capacity. WAL, catalog, auth and unrelated objects consume resources beyond the V2 relation total. Check current account limits on each visit; provider policy may change.

## 4. Record and decide

Use one private record per manual check, with no credentials or router/client identifiers:

| Evidence | Record |
| --- | --- |
| Identity | UTC start/end, environment, deployed version/commit, plan, scope of account/organization counters |
| Application | Actual response fields above, age of snapshot, any shedding/refusal or maintenance gaps |
| Cloudflare | Window, actual requests, CPU quantiles/max or unknown, error outcomes and scheduled successes/failures |
| Supabase | Billing window, database quota/average, current project disk/WAL, Storage bytes, cached/uncached egress and remaining allowance; both projects and organization totals |
| Interpretation | Actual versus modeled, data completeness/sampling, headroom, current provider warnings/restrictions, decision and next authorized check |

Use ordinary observed workload only; review both provider dashboards before raising cadence, adding devices or increasing retention. Compare the observed usage rate with the remaining allowance and billing days, label projections as projections, and account for other workloads in the same account/organization. If any meter is near exhaustion, maintenance is stale, errors indicate CPU/resource limits, or required evidence is unavailable, do not raise load or authorize activation. Investigate and seek owner approval for any settings or retention changes; never silently drop billing data, pay for capacity, remove an archive or bypass admission controls.

## 5. NV2-15 / NV2-24 hosted verification checklist (not executed here)

- After a separately approved deployment/validation procedure, bind results to the exact deployed Worker and environment. Observe normal, legal maximum-size, plain/gzip, replay and rejected requests from authorized real source workload; no fabricated Beta telemetry. Record the workload, actual request count, observed CPU distribution/max and resource-limit outcomes, and actual accounting/replay/consent behavior. If representative maximum-size coverage is not available, mark that gate incomplete, not passed.
- Review scheduled invocations and bounded subrequests, diagnostic fallback, storage allocation freshness, offline/cloud-delay distinction and notification leases. Real provider sends are separately protected; do not turn them on to exercise this runbook.
- At the start/end of the separately approved 72-hour soak, and on material warning, capture the above usage snapshots. Compare matched baseline/candidate real provider evidence, actual typical egress and remaining organization budget, not only local benchmarks. If the provider does not expose a required metric, record that limitation and request an approved bounded observation; do not infer a pass.
- Local acceptance of the maintenance implementation and this runbook does not authorize activation, external traffic, notifications, deployment, or satisfy NV2-24/25. Keep private evidence outside Git.

Further official references: [Workers metrics and analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/), [Workers errors](https://developers.cloudflare.com/workers/observability/errors/), [Supabase usage guide](https://supabase.com/docs/guides/platform/manage-your-usage), [disk size usage](https://supabase.com/docs/guides/platform/manage-your-usage/disk-size), [Storage usage](https://supabase.com/docs/guides/platform/manage-your-usage/storage-size).
