# V2 implementation — isolated database and scheduling checkpoint

This is the isolated foundation retained in draft PR #12, the bottom
layer of the native V2 Beta integration stack targeting beta-integration/v2.
The remaining layers follow in order #17, #11, #16, #18, #19, #20 and #21.
Earlier optimization-only results are historical evidence, not validation
of the current stack. Use GitHub's current base/head revisions and checks
for each layer; only the coherent integration tip is a release candidate.
Do not deploy intermediate layers or apply their experimental schema.

This checkpoint is an isolated implementation, not a deployable V2 runtime.
The experimental Worker gateway is implemented but disabled by default.
The experimental procd router runtime and separate V2 dashboard workspace are opt-in; no existing deployment or live migration invokes V2.
For continuation, read the [handoff](../docs/v2-handoff.md), [final plan](../docs/v2-final-plan.md), [living progress report](../docs/v2-progress.md) and [remaining objectives](../docs/v2-remaining-objectives.md). The progress resume header and objective register supersede historical checkpoint wording in this README.

## Selected compact candidate

Load schema/compact-runtime.sql, compact-billing.sql, compact-live.sql,
compact-history.sql, compact-control.sql, compact-ingest.sql and compact-reclaim.sql, in that
order, in a disposable database only. Numeric internal producer keys,
unified observation directory, readable detail blocks with stable offsets and retention-only pruning, inline
fingerprints, independent receipt retention, serialized admission and
per-stream replay floors. The earlier foundation.sql, ingest.sql,
reclaim.sql and compact-layout-experiment.sql are comparison prototypes,
not additional migrations.

The traffic ledger separates short-lived overlap guards from exact
quarter-hour totals, boundary-crossing intervals and clock-unallocated
bytes. monthly_usage_summary accepts calendar_month or billing_cycle,
with a shared timezone and revisioned custom day (1–31, clamped per
month). Selection does not mutate the ledger or policy. Current/previous
periods return retained observations, not historical as-of snapshots.
The isolated fallback timezone is Asia/Kolkata; the first valid router timezone seeds the policy if no owner settings exist. The owner can configure timezone, start day and optional quota. ISP quota/reset remains tied
to billing-cycle view.

Core metric history: full observations 3 days; hourly 30 days; daily
180 days; weekly 2 years; monthly 5 years; yearly 10 years. UTC calendar
boundaries, ISO Monday weeks, real month/year lengths; separate billing
retention 400 days. Retention deletes expired fine buckets independently,
not by destructive aggregation of previously rounded averages.
Logs, critical events and diagnostic snapshots are accepted as independent seven-day event records; structural heartbeats deduplicate boot-scoped versions. Only core metric rollups are implemented; broader collector summaries,
rate-aware caps and actual steady-state resource budgets need validation.

Shared stream registry, strict V2 observation envelope and reference
monotonic scheduler implement independent count/interval policies and
coalesced publication previews. The experimental BusyBox agent uses a registry-parity-tested native schedule, RAM spool and background transport. Full collector parity and resource safety remain release gates. Limits and defaults are provisional until hardware tests.

## Validation

See the current progress report for test counts and validation. Typecheck passed. Previous one-day
compact benchmark (before the latest live and calendar rollup changes)
processed 56,016 observations in 1,440 requests, 32.40 MB allocated.
Do not extrapolate that as a validated complete lifecycle budget.
Rebenchmark the complete candidate before selecting final schema.

See docs/v2-progress.md for implementation status, known limitations,
benchmark evidence and the remaining release gates. Native PostgreSQL 18.6 lock-race tests pass; hosted PostgREST concurrency,
provider advisors/API exposure, firmware-matched packages,
private migration/restore rehearsal and approved Beta soak are still
required. Do not apply these SQL files to a hosted environment or delete
live data.


Current structural metadata is pinned by latest-per-kind references, and
maintenance separately caps routine logs (8,000), critical logs (2,000)
and diagnostics (50) per device. WAN overlap guards contain only coalesced
monotonic coverage ranges; byte totals remain in the authoritative ledger.
See the progress report for measured storage and release limitations.


Daily admission uses separate charged-JSON pools (64 MiB ordinary, 24 MiB
WAN-containing, 8 MiB control). Cached V2 relation allocation at 160 MiB
or stale measurement sheds ordinary observations explicitly; at 320 MiB
new batches retry. Exact replays remain available. The existing Worker
cron invokes one bounded V2 maintenance cycle only when EXPERIMENTAL_V2=1.
These are provisional pressure safeguards, not guaranteed physical project
limits; see docs/v2-progress.md for limitations and benchmark results.

Experimental diagnostic lifecycle: owner creates one bounded job at a
time; active producer claims it and submits a matching snapshot before
ten-minute expiry. Remote diagnostics are disabled by default and require
both diagnostics_enabled=1 and v2_remote_diagnostics=1 on the router.
Only system, PPE and EDMA read-only captures are supported; local consent
is loaded on service restart. The V2 dashboard lists requests and lazily
reads retained results. No live deployment or router validation implied.


The owner control plane supports one-device enrollment with exact
consumed-code replay before expiry. V2 router generates a device UUID
and credential before POST /api/v2/devices/enroll, submits device_id and
credential_hash plus enrollment_token, and retains a private RAM attempt
for retry. The reply contains device_id/protocol_version only. Owner
GET /api/v2/devices/:id/credential-status returns revision/revoked;
rotate requires expected_revision and credential_hash, revoke requires
expected_revision. Matching retry returns the same revision; a stale
change cannot overwrite a newer one. Dashboard keeps unconfirmed
replacement in memory. No server plaintext device credential or
routine flash journal. Reboot/expiry/orphan rebind and local interrupted
commit/confirmation recovery remain V2-19. This is a matched experimental
V2 contract, not a deployed migration. Other controls include CPU/memory/temperature threshold incidents, offline
detection, incident acknowledgment and diagnostic cancellation. LuCI
supports V2 enrollment, credential tests, local independent cadence
controls and remote diagnostic consent. The separate V2 workspace
exposes overview, history, event logs, usage, diagnostics, alerts and
credential settings. Run pnpm test:browser:v2 for its isolated desktop
and mobile fixture walkthrough; pnpm test:browser remains V1.
Both server and frontend experimental flags remain unset in production.

Experimental upload recovery uses an authenticated, credential-lock-serialized
RPC: a committed batch returns its exact receipt; an uncommitted batch is
fenced before smaller resealing is permitted. No timeout is proof of noncommit.
Confirmed noncommitted singleton rejection records explicit loss; three
consecutive isolations pause transport for review. Auth rejection pauses
transport until restart. Recovery fences retain nine days, maximum 256 per device.
See the progress report for limitations and release gates.

Registration requires a fresh server challenge and compare-and-set confirmation.
Update the experimental router and Worker together; old V2 agents cannot
register with this contract. Diagnostic status includes terminal capture and
capacity failures; history uses bounded revision deltas for complete ranges.
See docs/v2-progress.md for remaining trust and resource validation gates.


### Native PostgreSQL concurrency (disposable cluster)

Run with native PostgreSQL binaries installed or extracted in a local cache,
as a non-root user. No Docker, provider connection, system service, or
database URL is required.

```sh
NICX_PG_BIN=/usr/lib/postgresql/18/bin pnpm test:v2:postgres
```

For relocated distro binaries also set NICX_PG_SHARE to the matching
PostgreSQL shared files directory and LD_LIBRARY_PATH to matching extracted
libraries, where required. The harness creates a private temporary cluster,
binds only a Unix socket, removes inherited PG* connection settings, loads the
seven selected schemas and shuts down/removes the cluster on completion. It
asserts actual lock waits through pg_stat_activity. It does not verify hosted
Supabase/PostgREST behavior or an installed router.

Registration preparation charges admission once; confirmation of the same
challenge does not charge it again. Expiry is checked after the credential
lock is obtained, and rotation/revocation invalidates unused challenges.
The internal registration helper is service-role-only and not a public
Worker route. Local opt-out discards only the revoked streams and unseals
private mixed batches; unaffected records retain their immutable observation
identities, even when the original upload was already committed. Prior
uploads cannot be recalled. A bounded atomic singleton quarantine journal
prevents a retry or process crash from incrementing the same isolation streak
or cumulative quarantine loss twice. Ordinary RAM losses remain best-effort,
not a complete persisted traffic-coverage ledger.

### Per-stream reported loss and WAN duration

The router reports sparse cumulative counters in the existing typed
agent_health detail. coverage.version=1; each stream maps to a six-element
tuple in this order: skipped slots, failed collection/queueing, evicted
records, privacy discards, server rejections, fenced discards. Omitted
streams have no losses reported by that snapshot, not proven complete
coverage. Unknown contains unattributed/older counts. Local losses sum
failed/evicted/privacy/fenced, while missed slots and rejections remain
separate; individual and aggregate counters saturate at 999999999.
Log reader dropped occurrences are separate, current-reader counts.
The ledger is RAM-only, bounded, producer-scoped; atomic receipt/fence
markers prevent the same pending batch from being counted repeatedly.
Ordinary eviction and schedule transitions are best effort across arbitrary
process kills. No new table, request cadence, flash writes or service.

The new gateway requires the strict versioned agent_health detail, so
coordinate the experimental router and Worker. Retained earlier detail
is displayed as unavailable rather than fabricated zero. The owner
dashboard uses the same specialized live/history renderer; monthly
usage displays existing SQL-reported attributed interval duration/count
for RX and TX, not unique time coverage, uptime or an ISP-meter guarantee.
Per-uplink accounting and complete time/coverage provenance remain gates.

### Independent uplink accounting

The existing traffic observation may carry detail.uplinks: fixed wan
and usbwan keys with numeric ifindex and exact decimal RX/TX delta
strings. The two roles share the observed monotonic interval; only
continuous, distinct link identities are emitted. A surviving role
can have an interval even when the combined values are null. Aggregate
values, if present, must agree with the sum of the included roles.
The selected compact schema stores combined, wan and usbwan as
separate scopes in the existing ledger and overlap tables. Receipt
admission is atomic across scopes and exact replay does not add bytes.
A role overlap rejects the entire observation. Historical aggregate-only
observations cannot be split into role totals.

The owner monthly usage endpoint accepts scope=combined (default),
scope=wan or scope=usbwan. The dashboard switches scope without
adding requests to the router or summing overlapping scopes. Combined
usage includes only complete aggregate observations. The individual
views may retain additional valid intervals; do not add them to
combined usage. The router's saved billing timezone and cycle apply to
all scopes; configured ISP quota is shown only for combined. Independent
per-ISP calendars and arbitrary uplink identities are outside this
checkpoint. Scope-aware reclamation preserves existing per-table limits.
The experimental schema must be recreated/migrated together with the
Worker before any V2 deployment; no live database was modified.

### Clock provenance and calendar attribution

V2 reads a boot-bound RAM NTP proof (separate from the legacy marker).
A clock epoch changes on step/stratum, stale proof or a detected offset
discontinuity. Consistent periodic refresh can preserve the epoch.
A traffic interval includes detail.clock_proof only when both endpoints
share fresh evidence: start_epoch/end_epoch and start_sync_ms/end_sync_ms.
Server validation checks the epoch and ordering, 30-minute freshness,
two-second duration consistency and two-minute proximity to its immutable
estimated boot timeline. Missing or semantically invalid evidence keeps
exact monotonic bytes in the unallocated ledger rather than calendar
buckets. Malformed wire proof objects are rejected at ingress. No new
stream, request, table, flash write or external clock service.
The clock-uncertain retained duration is exposed separately, not a
selected-period loss or unique wall-clock coverage metric. These bounds
and actual NTP event cadence require router testing; source-reported
evidence is not external attestation. Legacy log clock behavior is
unchanged. Coordinate the experimental router and Worker/schema upgrade.

### Unique reported wall-time coverage

Quarter-hour billing buckets retain bounded, per-direction integer
millisecond multiranges for each existing traffic scope. Overlapping
reported wall intervals merge; intervals crossing a bucket boundary
split only for coverage, not byte attribution. Fractional endpoints
round inward. Each direction admits at most 16 disjoint ranges per
bucket; a merge exceeding the cap retains the existing projection and
sets a sticky limitation flag. Byte totals remain independent.
The owner summary returns wall_coverage with elapsed time (future
excluded), recorded and unconfirmed milliseconds, fragmentation flags
and a retention flag. These are lower-bound reported wall intervals,
not verified uptime or ISP-meter completeness. Missing or old
aggregate-only intervals cannot be reconstructed. The same billing
retention policy applies to the coverage projection. No new telemetry
stream, upload request or database table. The experimental schema and
dashboard must be upgraded together before V2 deployment.

### Typed collector details and source quality

Wi-Fi, connectivity, process CPU, conntrack and filesystem use bounded
collector-specific wire contracts. The ingress gateway rejects inconsistent
or foreign fields and recursively removes recognized sensitive dynamic keys
from generic rich detail; free-text redaction remains best effort.
Validated log-event timestamps and traffic clock evidence are preserved.
Slow collections distinguish known unavailability, disabled probes, and
partial versus valid measurements where the source contract permits.
A failed attempt can produce an unavailable collection_failure marker
while incrementing the existing loss ledger; delivery is not guaranteed
under pressure. The dashboard renders structured live and historical
details, distinguishes missing measurements from zero, and retains raw
detail access. Coordinate the V2 agent and Worker upgrade. Other rich
collector families still require strict privacy and completeness contracts.

### Registration capacity

New producer registration (including confirm after challenge) is
serialized under the credential lock and bounded to 64 new identities
per device per UTC day and 32,768 lifetime producer identities per
device. A nonmissing cached V2 allocation measurement no older than
15 minutes and below 320 MiB is required for new identities. Existing
identity retries do not consume the new-identity allowance, and
credential rotation does not reset it. Do not delete retired boot or
producer identities to bypass the ceiling. Owner-confirmed linked successor is supported at actual exhaustion:
revision-fenced permanent retirement, new UUID/credential and separate
ledger, old replay fences preserved. Both devices consume existing
five-device limit. No automatic merged total or cap reset. Measured
long-term project capacity remains V2-17/22.
These limits are experimental, not hosted quota guarantees.

### Existing-device binding and recovery

Owner rotates selected V2 device token; use its UUID, Worker HTTPS origin
and replacement token in LuCI Bind existing V2 device. RPC verifies exact
binding before local publication. V2 enrollment/bind/recover use the
private bound token file as the roll-forward record; if UCI commit fails,
leave agent stopped, then explicitly Recover saved V2 binding, which
rechecks server credentials. No extra plaintext persistent journal.
Rotation/rebinding never resets registration limits. GET
/api/v2/devices/:id/registration-status is owner-only and on-demand,
returning daily/lifetime usage, next-day boundary, revoked, storage
status and linked predecessor/successor. Local SIGKILL recovery tests
pass; no actual power-loss or hosted/physical acceptance claim.

Native SQL regression includes actual integrated V1/V2 synthetic
archive/transfer/restore and rollback. The private offline utility stays
outside Git and has been tested with the fixture. Preserve legacy data
in separate verified V1 archive; fresh exact V2 ledger, compatible
billing settings and disabled rule drafts. Actual source/external objects,
archive access and live migration/cutover are not authorized.
