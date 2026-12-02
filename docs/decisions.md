# Architecture decisions — 25 November 2026

## ADR 001: retain the requested cloud stack
Outbound verified HTTPS → Hono Worker → one transactional Supabase RPC → PostgreSQL. Dashboard uses Supabase Auth, read-only RLS-protected queries and one device_latest subscription. Static assets bypass Worker execution. No D1, Neon, Redis, VPS or always-on computer. Direct ingestion would put more validation and enrollment complexity in public PostgreSQL functions; Edge Functions add another deployment and invocation budget without a benefit for this workload.

## ADR 002: isolate from firmware development
The standalone monitor repository owns the router package and web application. Its `openwrt/` recipes stay compatible with OpenWrt's Git feed layout. Build the monitor's APKs in a prepared SDK. Firmware consumers can pin the package source without participating in monitor releases.

## ADR 003: compact storage and bounded retention
One common metrics row per 10-second sample, sparse detail payloads at their own interval, one latest state per device. Aggregations preserve min/max/sum/count and counter deltas separately. Defaults are storage-budgeted and documented as estimates until actual pg_total_relation_size measurements exist. Seven raw days plus long rich JSON histories cannot be promised inside 500 MB. Maintenance rolls up before deletion and stops accepting lower-priority data on an application storage guard. PostgreSQL DELETE reuses space after vacuum; it does not immediately shrink allocated files.

## ADR 004: shell first, measure before native rewrite
BusyBox ash + bounded awk parsers + existing ubus/jshn. curl is an explicit package dependency for bounded HTTPS timeouts, headers and response handling. No Python or JS on the router. A native implementation can reduce forks but adds cross-compilation and HTTP/JSON dependency maintenance; only measured router overhead can justify replacement. Persistent state is limited to UCI and enrollment credentials; queues and status are RAM.

## ADR 005: capability detection and privacy
Never assume PPE, ath11k debugfs or dnsmasq counters. Read installed source and runtime capabilities. Debugfs is not mounted or changed by this agent. Driver snapshots are read-only and opt-in. No DNS browsing history or full configuration files. Local address anonymization uses keyed hashes where supported; unavailable anonymization means omit identifiers. Kernel reservations and slab attribution must not be fabricated from missing memory.

## ADR 006: trust and failure boundaries
Device credentials authenticate even with an incorrect clock; boot UUID plus sequence gives idempotency for buffered/out-of-order records. Server timestamps are authoritative for liveness. Each payload states clock quality. Enrollment is single-use and short-lived. Config synchronization is strictly allowlisted; no commands. Telemetry can fail or be disabled without changing networking services.

## ADR 007: monitoring interface
Compact industrial instrument panel: slate/navy, cyan data accents, amber warnings, clear monospace numbers, strong readable labels. Empty states describe missing enrollment/data; no fake chart values. Navigation groups system, traffic and operations. Responsive sidebar becomes a mobile drawer. Charts are lazy-loaded ECharts with shared range, zoom and null gaps. Local configuration failure is explained before login.

## Deep system telemetry

The agent uses existing sparse detail records for the RAM ledger, allocator reports and CPU breakdown. Its sysfs and procfs readers are bounded. Keeping firmware-reserved RAM and overlapping diagnostic views separate from Linux-managed accounting makes both discrepancies visible. Cloud schemas and router enrollment stay compatible.

## Historical observation statistics

History and incremental history expose the per-gauge valid counts and extrema
already retained by the rollups. The dashboard combines means by valid sample
count and uses original extrema rather than extrema of bucket averages. Missing
counts in older API responses produce an explicitly labeled equal-point mean,
not estimated sample weights. These are observation-weighted summaries, not
wall-clock-weighted averages. Instantaneous memory and temperature readings do
not measure a time interval; legacy CPU rollups lack verified CPU measurement
durations. Newly timed rollups retain interval statistics when all valid CPU
observations have validated durations (see below). Do not substitute network
counter elapsed time for CPU coverage or infer missing periods.

### Initial raw-only CPU interval design (superseded below)

The initial design exposed `cpu_window_s` through history, extracted from
the existing CPU detail only when the aggregate gauge exists and both duration
and observation uptime are JSON numbers, duration is 0.001–3600 seconds and
CPU uptime is between that duration and the sample uptime. In that initial
design, rollups and tail reads returned null and the UI required valid raw
durations. The long-term design below supersedes that limitation: both history
and incremental history can return a duration and interval mean for fully
timed rollups; legacy or incompletely timed buckets remain unknown. Neither
design substitutes network elapsed time or backfills missing intervals. This is an average of measured
interval values, not a wall-clock-coverage estimate or exact tick-weighted
reconstruction. Intervals may overlap or cross the window boundary, and
unobserved periods are not imputed. The one-hour limit is a conservative
validation bound, not an assumed collection cadence.

### Long-term CPU interval statistic

The earlier raw-only design is extended by two nullable doubles in existing
minute/15-minute/hour/day rollups: duration sum and CPU-percent-seconds sum.
The existing batched ingestion upsert populates these once for accepted raw
samples; raw JSON duration is validated once per sample before fan-out. A
bucket with any valid CPU reading missing its duration permanently has unknown
duration statistics. Buckets with no valid CPU reading do not poison future
valid values. Legacy valid buckets remain unknown without a backfill; storage
pressure that strips detail likewise prevents a complete weighted statistic.
The migration adjusts the logical byte budget for existing rows' new null
fields. Both history RPCs keep the existing owner check and invoker privileges.
Summaries describe returned observations/buckets, not exact wall-clock coverage.
No extra index, row, request, write statement, or raw data rewrite.

### Greenfield storage architecture

Adopt the measured compact raw layout, bounded rollup counters, selective
diagnostic downloads, and direct queue staging described in
[storage architecture](storage-architecture.md). Keep PostgreSQL, existing
security and retention model, and readable APIs rather than replace them
with a bespoke compressed-block or multi-store system. New storage-only
tags are reserved; replay hashing remains canonical. Migrations and
candidate deployment remain separate from live environments.

### V2 transaction and RAM recovery checkpoint — 2026-12-01

Use a disposable, socket-only native PostgreSQL cluster to verify actual
credential-row lock contention, in addition to PGlite and Worker fixtures.
Do not add Docker or an always-on local service for this purpose. Reserve a
registration admission slot at challenge preparation, not a second time at
confirmation; evaluate challenge expiry after acquiring the lock. Credential
changes remove outstanding challenges atomically. Privacy opt-out unpublishes
an affected sealed body before deleting only the revoked stream's records.
Rebatch unaffected records with unchanged identities; SQL deduplicates them
even if the earlier body was committed. A prior private upload cannot be
recalled. One bounded RAM journal records singleton fence isolation identity,
streak and independent cumulative quarantine loss. It is not persistent
flash storage and cannot prove exact coverage across reboots. A partially
published identity or batch must never permit sequence reuse or a cross-scope
upload.

### V2 per-stream coverage reporting — 2026-12-01

Reuse existing agent_health observations rather than add a separate
loss stream, table, request, or persistent router write. Keep a sparse,
bounded producer-local cumulative counter ledger with exact pending-batch
replay markers for receipt/fence losses. Missing slots, failed collection,
eviction, consent discard, server rejection and fenced discard are
distinct categories. Report current-reader log occurrences separately
from grouped records. Require a strict typed health payload and use
existing read/retention paths; never sum cumulative snapshots across
time. Show reported attributed WAN interval durations, not a completeness
percentage, until independent clock/coverage provenance can establish
unique coverage. Accept the measured modest host bulk-eviction overhead
in exchange for explicit attribution; verify on actual hardware later.

### V2 fixed-role accounting — 2026-12-01

Use the existing network sweep and traffic observation. Keep the combined
ledger conservative; preserve surviving WAN and USB WAN intervals in
separate fixed-role scopes rather than invent complete aggregate data or
add a new stream. One numeric ifindex per role and exact decimal bytes
form a bounded projection. Use existing tables with scoped keys and
shared atomic receipt admission; any overlapping scope rejects the whole
item. No extra request or router collector. All views use the saved
billing calendar; combined quota is not reused for individual uplinks.
The accepted trade-off is up to three ledger scopes for fully observed
dual-uplink intervals, with explicit storage benchmarking still required.
Do not reconstruct role totals from aggregate-only history or sum
combined and per-role totals.

### V2 clock evidence — 2026-12-01

Require a fresh boot-bound NTP event and consistent clock epoch for
traffic calendar attribution, without requiring an externally hosted
clock service. Use one atomic RAM evidence record, 30-minute freshness,
two-second consistency and a conservative two-minute server boot
timeline tolerance. Do not move the immutable registration anchor or
erase exact monotonic bytes when wall attribution fails. Reuse existing
unallocated ledger durations, expose them separately from the selected
billing period and avoid claiming unique coverage. Keep V1 log marker
behavior separate. Clock attestation, concurrent event ordering, delayed
registration tolerance and actual-router cadence are still open gates.

### V2 unique reported wall-time coverage — 2026-12-01

Store directional, bucket-relative millisecond multiranges in existing
billing buckets rather than retain an unbounded per-observation wall
history. Union overlapping intervals across boots; split only coverage
at quarter-hour boundaries. Cap at 16 disjoint ranges per direction,
preserve previous coverage when a merge exceeds the cap and disclose
the limitation. Do not reduce exact byte totals or invent missing data.
Clip the denominator to elapsed calendar time and distinguish
unconfirmed time from verified downtime. Accept the measured static
allocation trade-off provisionally; worst-case fragmentation and
steady-state write/WAL costs remain storage-budget gates.

### V2 collector contracts and source quality — 2026-12-01

Validate the actual bounded router projections instead of accepting
arbitrary rich objects for Wi-Fi, connectivity, process CPU, conntrack
and filesystem. Drop recognized sensitive dictionary keys rather than
rename and collide them. Preserve validated timestamps and traffic
metadata. Use conservative partial status when source completeness is
not established; explicit unavailable markers describe failed attempts
rather than fabricated zeros. Reuse the existing stream, loss ledger
and storage path. Render structured views for the typed families while
preserving access to retained raw detail. Broader privacy enforcement
and hardware validation remain release gates.
