# Storage and bandwidth architecture

## Design decision for the greenfield project

Keep one PostgreSQL database per release environment, typed raw observations,
a single latest-state row per router, sparse JSONB detail, additive bounded
rollups, separate exact traffic billing buckets, and immutable diagnostic
receipts. Do not add a second database, a time-series extension, an object
archive for ordinary telemetry, or a bespoke binary block format. At the
single-router scale these would add deployment, query, retention and recovery
complexity without a demonstrated net benefit. The existing owner RLS,
service-only atomic ingestion, receipt identity and per-boot watermarks remain.

The storage contract and the readable API contract are deliberately separate.
The router's canonical JSON and optional negotiated gzip remain unchanged.
New raw rows store complete fixed-shape CPU mode objects as tagged m1 arrays,
and complete fixed-shape interface objects as tagged i1 arrays; partial,
extended and unknown objects remain JSONB. The seven memory gauges continue
using the existing typed-column marker. No numeric conversion, counter
rounding, downsampling or new per-observation row is introduced.

The exact codecs live in migration 20261130151419. Private packers are used
by ingestion. Public unpack_cpu_modes and unpack_sample_interfaces are pure
security-invoker functions with no relation access and restricted execute
grants. Direct reads of metric_samples are internal storage reads: callers
requiring readable interface or CPU objects must decode them or use
historical_snapshot. device_latest, historical_snapshot, history, billing
and existing sparse detail projections retain their intended readable shape.
New and old raw rows can coexist without a rewrite; old rows expire normally.

The Worker may send the same packed objects to ingest_packed_batch only when
the original body is at least 4 KiB, savings are at least 512 bytes and at least
5% of UTF-8 bytes. That RPC is service_role-only, security invoker, bounds the
packed sample array, reconstructs canonical input and delegates to the existing
atomic ingestion function. The canonical expanded body is still bounded and
replay hashes are calculated on that canonical object. Tags are reserved on
canonical input. This avoids relying on unverified PostgREST request gzip
support. It adds decode/pack CPU work but no new request or persistent write.

## Retention and physical layout

Keep existing raw and rollup retention and quotas. Metric rollups retain all
four existing resolutions and exact additive sums. Six observation counters
are narrowed to integer (migration 20261130152157); the existing history RPCs
still expose bigint counts. Counts must be nonnegative and no more than the
bucket's observation count; nullable traffic counts retain legacy unknown
semantics. Twelve samples per request and ten admitted batches per minute
give 120 observations/minute per device, so even 400 days of this sustained
maximum is below the integer ceiling. Privileged imports outside that domain
must fail validation rather than truncate. Sums, byte counters, timestamps,
and measurement precision are not narrowed.

Ordinary batch receipts omit the repeated no_diagnostics reason from storage;
the API reconstructs it from the explicit false disposition and absent
diagnostic. Historical unknown receipts and actual diagnostic reasons stay
distinct. Retain eight-day receipt retention, immutable replay matching, and
boot watermarks. Do not shorten these to save a few pages.

Do not change TOAST algorithm or rewrite raw relations just to reclaim space:
PostgreSQL page allocation and compression are workload-dependent. The native
fixture showed real savings from the tagged codec; a simpler synthetic
fixture may show smaller or no allocated-page savings. A fresh greenfield
database gets the new layout as rows arrive. The count type migration does
rewrite an existing rollup table and requires planned migration execution.
Never reset or replace a live database to obtain the new layout.

## Router and dashboard bandwidth

Sample selection appends directly to pending.new, instead of keeping a second
samples.part allocation. Logs still use bounded staging. Queue records are
not deleted until atomic pending publication; interrupted attempts retain
the queue and diagnostic request. Existing file-level allocation, priority
eviction, size limits and immutable retries remain. Compressing individual
small queue files cannot save their minimum filesystem page allocation;
packed segment queues would add framing, corruption recovery and priority
eviction complexity. Revisit only if measured outage workload warrants it.

Stable package graph and kernel capability reports already publish on change
or a heartbeat. SQM configuration now follows the same policy with a 30-minute
heartbeat checked at each scheduled detail scan. Status changes and unavailable
results bypass the throttle; unsent dirty state is retained. Dynamic qdisc,
CPU, RAM, traffic and other observed counters are not throttled. The displayed
configuration timestamp is the last published observation, and short historical
windows may lack a static snapshot. No extra router requests are needed.

Diagnostic list queries fetch identity, archive status, kind and request ID
only. Expanding a record loads that record's complete payload; the detail
remains mounted for the page and manual refresh can recheck it. CSV/JSON
exports fetch the exact visible IDs on demand, fail if a listed record has
expired, and preserve full payloads. Opening every record or exporting can
cost the full download plus metadata and extra requests. The normal list
refresh does not redownload closed or already visited bodies.

## Measured results and release gates

See benchmarks/README.md and optimization-audit.md for fixture definitions and
numbers. The main raw layout benchmark uses 25,920 ten-second samples with
native host collector shapes, synthetic CPU modes, changing counters and
repeated sparse detail at representative intervals. It is not a capture of
the real router's historical distribution. Both hosted databases' existing
rollup counts passed a read-only bounds check; this is not a deployed candidate
validation. The new migrations must precede deployment of the matching
Worker; raw data and dashboard use the current SQL functions. Test the full
migration chain on a disposable instance, then deploy in Beta after owner
approval, verify RPC exposure/RLS/advisors, run real ingest and archive/export
tests, and measure physical allocated bytes, Worker CPU and transfer bytes
against a controlled workload before Stable promotion. No live migrations,
data resets, release promotion or router changes in this cycle.
