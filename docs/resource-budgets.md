# Resource budgets and retention

All data-volume calculations below are **estimates**, not router measurements or provider billing. Run `pnpm estimate 1 2087` (router count and assumed logical row bytes; defaults shown). The estimate applies the per-router 30,000-row cap and separates retained bytes from cumulative monthly logical writes. The Settings view uses an illustrative 2 KiB per stored row: retained raw-row storage is bounded by retention and the row cap, while 30-day cumulative logical row writes estimate write volume, not retained storage or network traffic. Replace assumed row sizes with observed PostgreSQL relation/index sizes after several days. The hosted baseline observed on initial setup was about12.4 MB database/0.44 MB application relations with no routers or telemetry; this is a database measurement, not a forecast of steady state.

## Requests and network

10-second sampling yields 8,640 samples/day/router. New enrollments default to 60-second uploads: 1,440 Worker requests/day/router and 43,200/month before retries and expedited sends. Existing enrolled devices keep their configured cadence. Production cloud Cron adds 288/day globally (every five minutes). Database alerts still run every minute through pg_cron. The upload cadence is capped at ten sample intervals to leave space in the 12-sample wire batch; backlogged samples and critical logs can expedite uploads. One router therefore leaves substantial room below100,000 Worker invocations/day, but public abuse or many routers can exhaust it. Static assets are served directly. No continuous server/computer is required.

At an illustrative800–1,200 bytes per sparse raw row including a rough share of index overhead, three raw days/router need roughly21–31 MB. This is an illustrative assumption; early production measurements after the Beta 4 cutover were approximately 2,087 bytes per new raw row (45 samples, including initial collector snapshots), versus 1,376 bytes for older rows. These are logical row-size observations, not steady-state or full physical/index sizes. At the same sampling frequency, 2,087 bytes would be about 54 MB of logical raw rows over three days; the actual project was about 70 MB including older data and other relations. Measure again after representative steady state. The database caps raw rows at30,000/device, so seven days at10 seconds does not imply all60,480 samples will remain. The UI must display that cap. Five enrolled routers is the default service limit.

At an illustrative600-byte sample on the wire, metrics alone are5.2 MB/day/router before HTTP/TLS, Wi-Fi details, inventory, probes and logs. Sparse slow collector data is sent only after collection, not repeated every10 seconds. Curl may reuse a connection only during its own request; separate shell uploads incur TLS setup again. Measure WAN bytes and actual transfer time with the benchmark harness. The agent never runs automatic speed tests.

## Storage tiers

| Data | Default bound |
| --- | --- |
| Raw common metrics / sparse detail |3 days, configurable1–7;30,000 rows/device |
| Minute rollups |30 days |
|15-minute rollups |180 days |
| Hourly rollups |365 days |
| Daily rollups |400 days |
| Per-interface WAN/USB quarter-hour billing buckets |400 days |
| Routine logs |7 days,10,000 rows/device cap |
| Critical logs |Same configured log-age/row cap; severity priority is applied in router admission |
| Diagnostics / metadata |7 days or latest50/device; Storage deletion queued |
| Resolved alerts |90 days |
| Delivered notifications |7 days; undelivered work expires at30 days |

See actual SQL and database.md for exact retention precedence. Hourly/daily rollups are already accumulated when raw rows expire, avoiding a gap between an outage and a catch-up aggregation job. Rollups preserve per-gauge min/max/sum/count, counter totals and observed interval coverage. Percentiles are not implemented. Sample-weighted means are reported as such; irregular/adaptive sampling can bias comparisons. No claim is made that every rich process/client field has a year of separate numeric history.

SQL alert checks run every minute; expensive bounded retention scans run every five minutes or immediately under logical budget pressure. Manual maintenance still forces a cleanup; this avoids long transactions but can take several runs to catch up. PostgreSQL autovacuum reuses dead space. DELETE does not directly shrink allocated data files; bloat, WAL, indexes and other Supabase tables still count. Do not routinely VACUUM FULL a monitoring database: it rewrites tables and takes locks. Inspect and plan any physical rewrite separately.

The application tracks conservative logical bytes transactionally. At320 MiB new low-priority detail/log/diagnostic payloads are dropped with loss reporting; at400 MiB it rejects new batches with a retryable response until maintenance creates room. This budget differs from Supabase's physical/database-size meter. Auth, catalog, bloat and unrelated objects can reach provider limits earlier. Review actual project usage and decrease retention/frequency before the quota is close.

Storage archives have a separate750 MB application guard against the1 GB published Free allowance. Compressing a small diagnostic may save little; archives are optional and owner-triggered. Inline snapshot payloads remain small, so archiving is not a mandatory path for ordinary metrics. Object deletion is asynchronous; provider outages can temporarily delay reclamation. Bulk automatic old-log archiving is not implemented; page exports and grouped logs keep the default workload bounded.

## Realtime and egress

A fully accepted batch writes at most one latest-state row. One continuously visible viewer receiving one update every 60 seconds consumes about 43,200 Realtime updates/month/router, before protocol/auth overhead or expedited sends. Subscribers multiply deliveries. Only device_latest is published; the app unsubscribes while hidden/paused and uses bounded polling fallback. Chart history queries are capped and select an aggregate resolution appropriate to age/range. An already loaded frozen window is reused on alert-only refreshes; explicit refresh still reloads its history and snapshot. Incremental live history is reused only at the same resolution.

The browser can consume more egress than ingestion: an illustrative1,000-row×150-byte history response every30 seconds is about432 MB/day of continuous viewing. Actual response size varies; pause live updates or increase the configurable fallback interval when leaving dashboards open. Provider metering is authoritative. The initial version reports database/Storage bytes and planning estimates; it does not retrieve authoritative Cloudflare invocation or Supabase egress/Realtime billing counters automatically.

## Router RAM and failures

The default total state allocation is2 MiB:1.5 MiB queue plus a reserved work/pending/log allowance. Linux tmpfs files consume RAM and disk blocks matter more than byte lengths. Runtime process RSS, child peaks and page sharing must be measured on the JIDU6111. Beta 4 parent-only status measured 1,648 KiB RSS; a low-single-digit-MiB whole-tree performance claim remains unverified. RAM queues disappear on power failure or reboot; persistent telemetry flash writes are intentionally avoided.

The detailed CAKE history and service history panels fetch only while explicitly opened. Current queue, shaping-rate and service summaries remain visible without these queries. Closing a history panel cancels its in-flight request and stops its periodic refresh. Parsed historical observations are memoized across unrelated dashboard updates.

Bulk retention deletes on metric samples, system logs, rollups, bandwidth
buckets and ingestion receipts now sum the original logical row-size
estimator across the deleted rows and update the budget once per nonempty
statement. Insert/update accounting and all retention thresholds are unchanged.
This reduces repeated singleton tuple writes, particularly when deleting a
backlog, without changing logical live-byte estimates. Physical database
size, WAL and autovacuum behavior still require hosted measurements; existing
allocated files do not shrink merely because this migration is applied.

Raw samples and logs now insert in bounded sets (at most 12 and 100 rows,
respectively), and their INSERT accounting uses transition relations to
sum only actually inserted rows. Duplicate or discarded identities do not
increase the logical budget. Alert evaluation and sparse latest-state merge
still traverse newly accepted observations in order. The receipt is inserted
once with its final diagnostic outcome in the same transaction. No retention,
collection, schema payload or budget threshold changes are made.
