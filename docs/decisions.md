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
