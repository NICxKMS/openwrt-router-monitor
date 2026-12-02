# End-to-end resource optimization audit

## Baseline (2026-11-29, read-only production inspection)

PostgreSQL reported 68 MB total database size, approximately 50 MB for raw telemetry, 35,115 cumulative sample inserts and approximately 25,905 retained samples. Cumulative row updates: storage budget 348,669; rollups 134,106; connectivity 35,130; latest state 35,114; daily bandwidth 35,031; maintenance state 11,865. These are cumulative statistics, not a controlled before/after benchmark.

Statement statistics: cron maintenance 6,005 calls averaging 215.179 ms; PostgREST maintenance 5,873 calls averaging 217.715 ms; ingestion 11,018 calls averaging 47.821 ms; history 505 calls averaging 7.142 ms. Maintenance represented about 2,571 seconds of cumulative statement execution. Do not interpret this as billed CPU time. All 60 scheduled maintenance runs in the preceding hour succeeded.

## Changes in this branch

- Preserve 10-second sample resolution; default new enrollments to 60-second uploads. Respect existing device settings. Bound effective upload interval to ten sample intervals (wire limit 12), and expedite eligible backlog without bypassing retry delay.
- Send immutable inventory until acknowledged, not with each new batch thereafter.
- Group accepted samples before rollup and bandwidth upserts; publish latest state once per batch, preserving every raw observation and per-sample alert evaluation.
- Skip zero-delta storage budget updates without changing budget accounting semantics.
- Separate per-minute alert evaluation from five-minute retention scans, with forced cleanup on budget pressure. Production Worker skips redundant database maintenance; external delivery/cleanup now runs every five minutes. This trades up to five minutes of scheduled delivery latency for fewer invocations; database-side alert cadence remains one minute.
- Coalesce dashboard automatic refreshes; retain explicit refresh and foreground recovery.
- Use shared pnpm store locally and lockfile-keyed GitHub dependency caching.

For one router with uninterrupted 10-second sampling and 60-second upload configuration, nominal telemetry requests drop from 2,880 to 1,440/day, scheduled Worker invocations from 1,440 to 288/day, and combined volume from 4,320 to 1,728/day. Retries, urgent events, administration, and additional devices are excluded. New latest-state writes fall from up to 8,640 to about 1,440/day. These are estimates, not measured post-deployment costs. Existing devices need an explicit configuration change to obtain the upload savings.

## Next optimization work, prioritized

| Priority | Layer | Design and validation |
| --- | --- | --- |
| P0 | Release and migration | Reconcile hosted migration provenance: production records only the first six migrations, whose identifiers differ from repository filenames. Verify actual schema, apply ordered missing migrations on isolated Beta, validate Cron, data preservation and rollback. Never blindly push the entire migration chain. Publish compatible signed APKs and preserve production until verified. |
| P0 | Memory correctness | Distinguish Linux managed memory from physically reserved device-tree/firmware memory; use MemAvailable, PSI, reclaim, vmstat, zram, slab and OOM evidence. Keep overlapping counters separate, expose residual unknowns, never invent exact Qualcomm firmware allocation. |
| P0 | Package/service attribution | Use procd service ownership, PID ancestry, executable/package metadata and proportional set size where available. Shared dependency pages must not be double-counted. Bound scan frequency and peak allocations; support RSS-only devices with explicit accuracy labels. |
| P0 | Billing | Record durable timezone-aware billing boundaries and per-interface counter deltas. Test day 8, month end, resets, missing observations and transitions. Compute totals independent of optional quota; label incomplete historical reconstruction and intervals crossing boundaries. |
| P1 | Router | Measure parent/child RSS/PSS, CPU, fork count, tmpfs allocation, network bytes and queue loss under idle, WAN outage and memory pressure. Coalesce repeated proc/sysfs reads, avoid expensive process scans per sample, stagger detailed collectors, cache invariant inventory, rate-limit diagnostics. |
| P1 | Transport | Compare batch payload sizes and TLS setup costs. Keep verified TLS, auth and retry safety. Only add compression or native persistent libcurl transport if actual router benchmarks justify CPU/RAM and dependency cost. |
| P1 | Worker | Measure CPU per request and percentile latency; retain bounded validation, dedupe and single transactional RPC. Avoid extra round trips, cache only immutable public assets, avoid caching private telemetry. |
| P1 | PostgreSQL | Compare statement time, buffers, writes, relation size, WAL and autovacuum before/after. Keep sparse detail storage and durable aggregates. Consider change-only connectivity writes, retention indexing and incremental history queries after EXPLAIN evidence. Do not drop indexes or adjust fillfactor merely because of cumulative statistics; rollup HOT ratio was already about 99%. |
| P1 | Browser | Profile route loads, chart rendering and memory. Fetch only selected history ranges, downsample to viewport resolution, avoid redundant polling and realtime subscriptions, and pause hidden-tab work. Lazy-load expensive views only when bundle analysis demonstrates value. |
| P2 | Build/CI | Measure warm/cold CI duration, cache size and hit rates; reuse matching SDK/toolchain and pnpm content, isolate disposable worktrees and generated output. Do not add parallel build systems or duplicate release branches. |

## Advisor findings (production, read-only)

Unused indexes on notification_queue_device and alerts_time: retain pending representative workloads and FK/delete review. Multiple permissive policies on client_names: review duplicate SELECT path without broadening writes. RLS-without-policy reports for service-only tables are intentional deny-by-default, not justification for enabling public access. Leaked-password protection is disabled; review supported Auth plan and enable where appropriate. No production policy was changed.

## Reference material

- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/
- https://supabase.com/docs/guides/platform/manage-your-usage/egress
- https://supabase.com/docs/guides/realtime/postgres-changes
- https://supabase.com/docs/guides/database/extensions/pg_stat_statements
- https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index
- https://supabase.com/docs/guides/database/database-linter?lint=0006_multiple_permissive_policies
- https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection
- https://www.kernel.org/doc/html/latest/accounting/psi.html
- https://docs.kernel.org/filesystems/proc.html
- https://curl.se/libcurl/c/libcurl.html
- https://www.postgresql.org/docs/current/storage-hot.html
- https://docs.github.com/actions/using-workflows/caching-dependencies-to-speed-up-workflows

## Verification and remaining gates

Local Vitest: 127 passed. Database integration: 34 passed, one fixture skipped; schema test passed. Router suite: 30 passed, 40 skipped because native host prerequisites are missing. Python script suite: 38 passed. Workspace typecheck, preflight, dashboard build and Worker dry-run passed. Still require full native router suite, actual JIDU6111 benchmarks, signed APK and isolated cloud migration/deployment verification. No production or router runtime changes were made.

## Second implementation pass

Implemented durable timezone-aware billing, day-of-month and month-end handling, current/previous cycles, shared daily ledger, grouped process/service PSS and RSS, bounded memory diagnostic collection, staggered expensive collectors, incremental dashboard history with periodic reconciliation, package version reporting, and preview dependency cache reuse. Removed duplicate permissive client-name SELECT policy.

Measurement limitations: procd and process ancestry attribute subprocesses, and init-script ownership identifies the service package when available. Independently running shared dependencies are not arbitrarily assigned to a parent package. Process counts, PSS coverage and omitted detail are explicit; Linux and firmware counters cannot guarantee exact attribution of every physical byte.

Remaining release gates: reconcile hosted migration provenance, build and sign the APKs against the compatible SDK, test the Beta deployment and coordinated package upgrade, measure actual physical-router overhead and cloud resource usage. No production data or services were modified by these changes.

## Third pass and migration provenance (2026-11-29)

Production recorded six migrations, Beta ten before this pass. The five original matching production hashes and semantically identical advisor-index migration were verified; the latter differs only in whitespace/comment formatting and all three indexes exist. Beta's first ten exact digests matched the repository, and the five subsequent migrations were applied to Beta. Never use a blind db push across mismatched migration identifiers; apply only the missing ordered files after backup and verify the actual schema. No Production writes performed. Browser suite passed on both viewport projects using an existing Chromium binary. Subsequent safety migration keeps an open quota breach during a partial billing cycle and uses the actual reported upload cadence for offline detection. Old dashboard clients must be retired on coordinated cutover; no ongoing dual-write to the legacy daily ledger.

## Fourth pass: dashboard interface rebuild

The web application now uses a consistent light/dark workspace shell, dedicated landing page, independently loaded detail route groups, accessible mobile navigation, in-page section shortcuts, and mobile record cards. Overview tiles link to relevant diagnostic pages. Memory includes a reconciled partition only when the reported accounting counters form a complete, nonnegative sum; raw overlapping counters remain separately visible. Process and Wi-Fi filters are client-local. Billing prioritizes the current/previous cycle independently of history selection, with decimal-GB allowance totals. Alerts separate recent incident summaries from rule management. No new frontend dependencies or cloud subscriptions were added.

The freshness review also identified an adaptive-sampling false-offline edge case and a historical-window inconsistency. Both dashboard and scheduled alert logic now allow three times the greater of reported sampling and upload cadence, with a 120-second minimum and conservative fallback when a report is absent. The latest live observation is kept distinct from the historical snapshot. The additional migration was applied to isolated Beta only. The Beta Worker is not provisioned yet; Cloudflare OAuth is available locally, but a Beta-only backend secret and an authorized Beta owner account remain prerequisites for a real hosted walkthrough.

## Latest-only cutover and local UI

Removed legacy config conversion, ingestion aliases, historical Wi-Fi display fallback and unbound token acceptance from runtime. Added an explicitly run local migration for old settings and recoverable data, including original UTC daily totals archived as CSV without fabricating sub-day intervals. Router IANA timezone now drives the default display and billing calendars; user overrides remain independent. LuCI was redesigned with a compact status grid, collection/privacy/probe tabs and action panels, and idle/hidden-page polling was reduced. Added axe-core browser checks for WCAG A/AA tags. Live data migration, router installation and Production deployment remain separate release operations.

## Billing refresh and review closure

Live telemetry retains the configured refresh frequency. The Network page now reads current/previous billing totals and live daily history at two-minute boundaries instead of every telemetry tick; date/timezone, device and selected-range changes still invalidate the affected query, and explicit manual refresh bypasses the cadence. With a 30-second live refresh, this reduces ordinary recurring billing RPC reads from eight per two minutes to two for a single-page daily result (excluding initial load and invalidations). These are client-side request-count estimates, not a hosted measurement. The history-tail resolution follows the actual requested window and deduplicates by timestamp. Section shortcuts are mounted in the same suspense boundary as the deferred page and unavailable targets remain disabled. The coordinated latest-only cutover documented in releases.md intentionally rejects runtime compatibility and preserves recoverable data through the offline migration.

## Core refresh and chart rendering

Device metadata and the open-alert list are refreshed at approximately one-minute cadence in live mode, independent of the 30-second default telemetry reads. Explicit refresh and alert mutations bypass the cache; changing history windows also invalidates alerts. The most recent live-sample timestamp participates in connection freshness without losing a later heartbeat from the device metadata. Superseded core requests are aborted. Date/time chart labels share a bounded cache of 32 Intl.DateTimeFormat objects, and the daily chart no longer redraws merely because the live range moves. Daily chart labels use the actual billing timezone, not UTC. The ECharts bundle is already modular and lazy-loaded; preserve its existing zoom, tooltip, bar and comparison behavior rather than replacing the chart library solely to reduce bundle size. At the default refresh interval the two metadata queries drop from four to two per minute, excluding retries and explicit refreshes. Actual network savings need hosted measurement.

## Review follow-up

Optional and missing RAM counters are explicitly named as unreported. The measured composition and unattributed difference do not imply every kernel counter was available. Overview announces unknown alert status even when there is no cached list. Telegram delivery now leases at most five messages at once, sends to the configured chat sequentially with at least 1.1 seconds between request starts, and processes at most three such batches per cron invocation; storage cleanup remains separately concurrent. The quota-evidence migration protects against incomplete ledgers while recognizing deliberate threshold increases. SQL timezone lookup and offline migration accept case-insensitive valid IANA spellings. LuCI validates empty enrollment names without consuming the token; the mode-rejection test now uses a correctly bound credential.

### Bulk retention accounting (local validation)

The migration `20261130121714_batch_storage_deletes.sql` preserves existing
per-row insert/update accounting and replaces deletion accounting for the
five high-volume relations with one statement-level transition-table sum.
A fresh 5,000-row local fixture measured median DELETE time of
857.82 ms versus 50.20 ms (five alternating paired runs).
The [retained paired timings and source/host provenance](../benchmarks/README.md#local-database-retention-accounting-benchmark)
replace the previous aggregate-only evidence. The regression tests verify exact logical
byte deltas, no-op deletion, rollback and device deletion cascades. No new
API, grants, table, retention change or background service. The trigger
helper is private and executable only by privileged roles. The migration
requires brief table DDL locks when applied; no backfill or table rewrite.
Hosted advisors and physical WAL, lock-duration and relation-size comparison
remain deployment validation tasks; no hosted database has been modified.

### Bulk ingestion accounting (local validation)

`20261130122132_bulk_ingestion_writes.sql` batches raw INSERTs and log INSERTs,
reads boot origin/watermarks from the locked boot-session upsert, and publishes
one final receipt. The device and credential locks, rate limits, existing
retention filtering, duplicate precedence, ordered alert evaluation and
rollup/latest-state logic remain. Private transition-table helpers have no
anonymous/authenticated execution grant. Local paired runs measured 7.55 to
6.98 ms (six samples) and 18.17 to 11.18 ms (12 samples plus 100 logs), with
budget writes falling from 16 to 10 and 123 to 12 respectively. The fixture
checks exact logical accounting and equivalent retained data. Regression
coverage includes duplicate identities within one request, stale watermarks,
alert behavior, receipt writes and rollback after a malformed log. Hosted
concurrency, WAL, physical size and advisor checks remain deployment tasks;
no hosted database has been modified. The migration needs brief DDL locks,
not a data backfill or table rewrite.

### Duplicate memory storage (local validation)

`20261130123150_compact_duplicate_memory_gauges.sql` compacts only complete
exact duplicate numeric memory observations. The original typed columns are
retained; latest and historical snapshot paths reconstruct the object. No
schema column/index changes, backfill, or retention reduction. The 25,920-row
synthetic fixture measured 53.98 to 43.86 MiB of allocated raw relation bytes
(18.7% reduction), including unchanged indexes. This result depends on tuple
packing and payload distribution. Warmed ingestion medians increased from
5.30 to 5.52 ms and 10.15 to 10.55 ms in the normal/burst fixtures; accept
this small local CPU/time trade-off for measured space savings. The original
cold-plan comparison was less favorable, so the warmed test is documented
explicitly. The owner-scoped historical snapshot remains security invoker;
the new private helper is not executable by anonymous/authenticated roles.
Hosted advisors, WAL, physical allocation and concurrency remain unverified.

### Avoid unnecessary raw retention sorting (local validation)

`20261130124201_avoid_unneeded_raw_retention_sort.sql` changes only raw
hard-cap candidate selection inside maintenance. A materialized exact count
identifies over-cap devices; a bounded lateral selection orders only those
devices. The count and candidate selection share a statement snapshot.
The existing 30,000-row/device cap, 5,000-row/statement deletion limit,
age-based retention, watermark update, maintenance locks and alert logic
remain. The previously unspecified cross-boot timestamp/sequence tie is
resolved by boot UUID descending; no new global multi-device deletion
priority is promised. No new indexes or cached count state. The integration
fixture exercises 35,001 rows, two bounded passes, an under-cap second device
and rejection of replayed discarded samples. Local median candidate selection
improved by 74.8–87.1% below cap and 44.5–50.1% above cap. The measured
benefit is not an overall cron speedup; the over-cap path may touch more
buffers and visibility-map state affects the index-only count. Hosted
advisors, concurrency and workload-specific query plans remain unverified.

### Historical snapshot key-first reconstruction (local validation)

`20261130125022_historical_snapshot_key_selection.sql` selects winning keys
and their source sequence numbers before reading the values, retaining the
existing same-boot, selected-range, two-hour, sequence and uptime constraints.
The second lookup uses the existing primary-key identity and security-invoker
RLS. Explicit JSON nulls, unknown keys and compact memory observations retain
existing semantics. No schema columns, indexes, retention or API changes.
Twenty paired local runs on 25,920 synthetic rows measured 1.86 to 1.76 ms
for 15 minutes and 7.16 to 4.62 ms for two hours. Additional regressions cover
out-of-order uptime, same-uptime sequence ordering, non-object legacy detail,
range limits and source-specific memory reconstruction. This query still
scans eligible keys and retrieves the winners; hosted plans, concurrency,
advisors and real workload costs remain deployment validation tasks.

### Correct historical gauge aggregation (local validation)

`20261130125637_history_observation_statistics.sql` returns the existing
per-gauge counts and memory/temperature extrema from history and history_tail.
No storage columns, writes, indexes, backfill or new requests are needed;
seven scalar fields are added per returned point, so response size increases.
Both RPCs retain owner checks, security invoker and authenticated-only grants.
The dashboard combines valid-observation counts in one pass, keeps extrema,
and labels legacy point averages explicitly. A six-observation 10% CPU bucket
plus a one-observation 100% bucket yields 160/7 = 22.9%, not 55%.
Tests cover unequal counts, nulls, zero, underlying extrema, old responses,
raw/rolled-up/tail reads, and unauthorized access. This improves observation
statistics, not time-weighted CPU coverage or exact clipping of edge buckets.
Deploy SQL and dashboard together after Beta validation; old clients can ignore
added result fields, and new clients label missing counts. Hosted verification
and CPU-duration provenance remain pending.

### Avoid duplicate memory fields on the wire

The agent reuses the existing compact-memory marker only for the complete
seven-field numeric reading; partial and null readings retain the full
object. Worker validation enforces the reserved marker contract, including
zero-valued gauges. Existing database reconstruction and historical tests
cover compact and legacy observations. The actual host-generated fixture
was 12,264 compact JSON bytes versus 12,392 bytes with its identical full
meminfo object (128 bytes saved). At 10-second uninterrupted sampling, this
is 33,177,600 fewer uncompressed body bytes in 30 days, not a measured WAN
traffic reduction. The database already stores the compact representation,
so this is not an additional physical database storage saving. Deploy the
existing reconstruction migration and validated backend before the agent;
no hosted changes or device validation have been performed.

### Avoid redundant history reads for stale routers

The dashboard reuses verified rolling rollups only after a fresh HTTP latest
check matches the row associated with a previous successful sequential history
read. This avoids relying on a latest/history pair fetched concurrently. A
fake-clock regression on a stale six-hour window at 30-second refresh confirms
three history calls in the first five minutes (including initial load and
full reconciliation), versus eleven without reuse. Tests verify pruning,
recovery with the last actual tail cursor, delayed history reconciliation,
manual bypass, latest-read failure, backward clock changes and parallel healthy
reads. No change to other page queries, SQL, retention or sampling. The request
count is a local simulation, not a hosted cost measurement; delayed history
without a latest-row change waits until full reconciliation. The freshness
deadline uses the existing reported/configured cadence. No new persistent cache.

### Reduce diagnostic-page polling and initial rendering

Diagnostic records now use the existing 120-second summary refresh bucket
instead of every global telemetry tick. With a 30-second global refresh,
steady-state scheduled diagnostic list reads decline from 120 to 30 per
hour while the live first page remains open. Component tests verify one
initial request, no additional reads at 30/60/90 seconds, and one at the
120-second boundary. They also check freezing successful loaded bounds,
current-scope exports and expanded records after refresh. Snapshot bodies
mount only after first expansion; package-list text is deferred until its
own expansion. User actions and manual refresh bypass the schedule. The
full payload is retained in the response for export: no per-record network
request or new RPC. Visited record bodies remain mounted to preserve action
state. Offset pagination remains subject to concurrent retention deletions;
automatic detection of a new snapshot can take roughly two minutes plus
poll scheduling and network delay. No hosted request or browser CPU/RAM
measurements are claimed.

### Defer collapsed process member tables

ProcessGroups previously mounted every group's member table and calculated
related package totals regardless of disclosure state. Group summaries now
remain inexpensive, with a separate body mounted only while expanded. Member
column definitions are stable and member projections are memoized by source
array. The bounded synthetic fixture represents 32 groups and 64 reported
members (the existing collector limits). All collapsed groups retain 32
summaries but mount zero member tables, rows or resize observers instead of
32 tables, 64 data rows, 384 data cells and 32 observers. Opening a two-member
group mounts exactly one table with 12 body cells; fresh telemetry updates
that table and closing it disconnects the observer. Tests cover search through
collapsed members, dependency totals and expansion across new samples. These
are DOM/observer counts and not measured browser CPU, heap or rendering-time
savings. Filtering a group out unmounts it, as before. No data, API or router
changes; first expansion performs the deferred rendering work.

### Share chart timestamp and gap preparation

The pure chartSeries helper separates ordering, interval median and gap
geometry from metric-specific projection. Chart memoizes the main timeline
by the input array identity; compatible series share it and axis extent uses
the same ordered timestamps. Independent probe subsets and uptime comparison
arrays retain their own cadence. Tests cover missing values, isolated symbols,
duplicates, ordering and gaps. Three-series output was identical in the
local benchmark, with 57–60% lower initial preparation medians; reused
timeline projections were faster still. No downsampling, API or storage
changes. The memo retains an O(n) timeline alongside input samples while
the chart is mounted, and single-series/filtered-probe performance and actual
browser heap/paint time were not measured. Benchmark results are host
JavaScript timings, not whole-chart speedups.

### Network accounting correctness and remaining priorities

Network scan review found an aggregate could omit a disappearing uplink
without indicating incomplete coverage, and a role-changing interface could
bill a delta measured under its previous role. The collector now invalidates
the transition aggregate, resets per-interface deltas on role change, and
stages baseline writes before publication. Failed scans discard partial state
and stale traffic deltas. Tests exercise disappearance, recovery, role changes,
exact decimal subtraction and failure publication. These changes improve
correctness, not a measured speedup; baseline publication adds one rename.
A sustained discovery failure still cannot be distinguished from a truly
absent uplink. Retain three bounded status queries rather than replacing them
with a larger unmeasured interface dump or a stale device mapping cache.

Cumulative validation after this change: 136 native router/LuCI fixture tests,
194 application/Worker tests, 53 database integration tests (including exported
native agent sample), one schema test and 16 Chromium desktop/mobile tests;
all passed. Typecheck, build (Worker dry run), preflight and diff checks also
passed. This does not establish real router or hosted database performance.

Remaining priority decisions: use benchmarks/router-benchmark.sh and
analyze-router.py for matched stopped/running windows on the newly installed
firmware, with owner authorization; the November 29 Beta 4 measurements in
benchmarks are historical, not current candidate results. Hosted storage,
execution plans, concurrency, advisors and migration verification require
an approved Beta rollout. CPU sample averages are already valid-observation
weighted; a true interval aggregate requires actual CPU observation durations
and coverage provenance, not network elapsed time. Existing long-term rollups
cannot reconstruct those durations. Do not silently reweight legacy data or
add persistent aggregate fields without an explicit validated design. The
remaining performance work should be driven by these measurements rather than
additional speculative caching or shell changes.

### Raw CPU duration-weighted statistics

Migration 20261130143701 exposes validated CPU durations from existing raw
JSON detail. Raw history, rollup fallback, incremental history, missing or
malformed duration metadata and cross-owner authorization are covered in
integration tests. The dashboard preserves sample averages and shows a
separate duration-weighted mean only for fully timed valid CPU observations.
The 10-second 0% and 30-second 90% fixture produces a sample mean of 45%
and duration-weighted mean of 67.5%. Duration is not unique wall-clock
coverage; gaps, overlaps and edge intervals are not resolved. No persistent
storage changes or ingestion work. Local PGlite benchmark (20 paired runs)
measured a read-side cost of 3.31 to 3.71 ms for 90 rows and 15.40 to 19.75 ms
for 1,080 rows. Accuracy justifies this bounded extra work, not a performance
speedup. Long-term CPU duration aggregation remains unimplemented, pending
an explicit coverage and storage design. Hosted plans and advisors remain
unverified. Deploy the RPC and dashboard together in Beta after approval.

### Integrated remaining-priority review — 2026-11-30

The long-term CPU duration migration adds two nullable doubles to existing
rollups without extra insert/update statements or indexes, preserves older
buckets as unknown, and reconciles the logical budget for added null fields.
Regression fixtures verify raw and long-term reads, incomplete bucket handling,
legacy preservation, valid zero, null CPU, and matching tail reads. Warmed
local ingestion comparisons (20 pairs) measured 3.58/3.93 ms for six samples
and 7.88/8.12 ms for twelve samples plus 100 logs, with unchanged budget write
counts (10/12). Four existing rollup rows gained exactly 200 logical bytes.
Existing raw history duration extraction remains a read-side cost. This is
an accuracy improvement rather than an ingestion speedup.

Network discovery now retains ubus exit status and recognizes successful
down replies. A missing object returns 4 (confirmed on the running JIDU6111);
other failures, malformed replies and invalid/missing uplink counters suppress
combined deltas instead of presenting incomplete totals. Existing per-interface
continuity and bounded queries remain. On the real installed router, ten
alternating discovery sweeps using the same returned mappings measured median
10 ms old targeted, 20 ms status-aware targeted, 10 ms full-dump selector
prototype. Uptime timer resolution is 10 ms, so this does not establish a
speed benefit for a full dump. Keep targeted calls to avoid larger responses
and privacy/whole-dump failure coupling. No change to live agent or network.

Read-only hosted audit: Stable database 82,237,107 bytes; Preview 66,934,451
bytes, including system relations. Raw samples account for 59,940,864 and
47,915,008 bytes respectively (including 5,898,240 and 8,986,624 index bytes).
Estimated live raw rows 25,786/25,399. Stable metric_samples_pkey has 63,071
scans and metric_samples_time 317; indexes have distinct identity/time roles.
Both environments flag alerts_time, notification_queue_device and
diagnostics_archive_path as unused, but these support chronological alerts,
foreign-key deletion and archive lookup; retain them (40 KiB total Stable).
Both show ten intentional RLS-without-policy informational notices and a
leaked-password protection warning; no authentication settings changed.
Representative read-only three-hour raw projection uses metric_samples_time
and an incremental sort (27 KiB peak), with 1080/1076 rows and one execution
of 264.462/223.142 ms respectively; these are existing-schema hosted plans,
not benchmarked candidate RPCs or a controlled repeated latency comparison.
Stable latest migration 20261129172712; Preview's corresponding migration
record is 20261129181124 named nicx_20261129172712_historical_billing_as_of.
Do not infer schema divergence solely from different recorded timestamps.
Candidate migrations not deployed. Reconcile migration names/history in Beta
before rollout and rerun advisors and plans against the candidate.

A read-only live router observation used the existing authorized SSH path,
no service stop or writes: installed agent 1.1.0_beta4-r1, kernel 6.18.60,
28 observations/28.82 s, system busy 3.088%, estimated agent tree CPU 1.201%,
median MemAvailable 126196 KiB, peak observed summed RSS 11932 KiB, maximum
queue allocation 20 KiB, PSS unavailable. Monitoring was confirmed still
running. This is a short existing-agent observation, not a controlled baseline
or candidate overhead comparison. Candidate hardware measurement requires
installation of the exact matching firmware and agent after owner approval.
No router settings, hosted data, deployment or PR changes were made.

### Upload bandwidth and repeated structural metadata

Negotiated gzip is restricted to telemetry via application/gzip, with explicit
96 KiB compressed and expanded input bounds; other API routes remain JSON-only.
The Worker decodes to canonical JSON before existing schema, redaction and
logical-size checks. Router fallback preserves the original pending body and
receipt identity. Tests verify lossless ingestion equivalence, oversized
expansion/input rejection, invalid/truncated streams, unsupported API routes,
plain retry and acknowledged savings. Actual JIDU6111 gzip fixture reductions
were 89.65% (6600/683 B), 80.50% (17814/3474 B), and 90.72% (40242/3736 B).
These are synthetic body sizes, not measured WAN totals or production uploads;
the rich fixture repeats a diagnostic report and can overstate savings. No new
runtime package dependency; temporary RAM copy and compressor work add bounded
overhead. Cloudflare hosted behavior still requires candidate Beta validation.

Stable package dependency graphs now publish on change or a five-minute
heartbeat (checked at the next scan), preserving dirty state, immediate
unavailability and restart behavior. Synthetic 25,920-row fixture with
12-service graph showed 80% fewer graph reports and 8,477,568 fewer logical
bytes (55,458,534 to 46,980,966), but identical physical allocated size.
This is a deliberate trade-off for structural metadata, not downsampling of
resource gauges. Historical graph availability can be lower in short windows.

Read-only hosted audit confirmed both databases default to PGLZ. Preview
8,507 of 25,399 raw detail rows were compressed; Stable 8,938 of 25,798.
An isolated six-variant PGlite benchmark found identical allocated size
45,989,888 bytes under PGLZ/LZ4 and tuple targets 2040/1280/1024, with
864 compressed detail rows per variant. Retain current compression settings;
no evidence supports rewriting tables or adding storage machinery. No live
changes, uploads of fixture telemetry, schema changes or deployments.

### Greenfield storage and bandwidth architecture pass

All seven previously listed storage/bandwidth priorities received an
implementation or measurement-based decision. See storage-architecture.md
for the design, compatibility boundary, and deployment constraints. Tagged
interface and CPU-mode storage reduced the native-shaped 25,920-row
fixture from 67,674,112 to 53,321,728 allocated bytes (21.2%); unknown and
partial objects remain unmodified. Packed Worker RPC restores canonical
input before hashing and checks; forced ingestion benchmark shows added
read/CPU overhead, no additional writes. Six samples saved 912 bytes
(8.7%); log-heavy batch saved 3.6%, below the real selector threshold.
Rollup narrow counters saved 1,171,456 allocated bytes over 69,640 rows;
ordinary receipt null reasons saved 114,688 over 11,520 rows. Existing
hosted Preview and Stable have 6,802/8,139 rollups, maximum sample_count
8,636 in each, zero invalid counts. Read-only audit, not candidate migration.

Direct pending staging saved 12 KiB of tmpfs allocation at publication in
both six-sample fixtures (0/100 critical logs). This does not reduce the
minimum allocation of individual queued records; no packed spool rewrite.
Unchanged SQM structural reports follow change/30-minute heartbeat policy;
default 300-second scan detects changes at the existing cadence. Diagnostic
metadata-only list reduced a synthetic 21-record JSON response from
254,164 to 5,671 bytes (97.8%); one expansion brings total to 17,620 bytes.
Exports retrieve exact current page IDs and fail on retention race. The
actual data distribution and HTTP compression affect realized bandwidth.

Decisions: retain existing four resolutions, retention, indexes, security,
TOAST settings and separate diagnostic archives; no wholesale database
reset, replatforming or schema squash. No live writes, migrations, deploys
or router changes. Actual hosted savings, query plans/advisors and Worker
CPU must be validated on approved Beta candidate.
