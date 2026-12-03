# Measurement evidence

Historical physical JIDU6111 measurements are recorded in [the initial short-run report](jidu6111-2026-11-25.md) and [the Beta 4 field observation](jidu6111-2026-11-29.md). They are limited observations under normal household traffic, not controlled forwarding benchmarks. The shell agent fixture tests and host timings remain separate evidence.

Copy `router-benchmark.sh` to `/tmp` on the router after installing the packages. Run comparable observation windows with telemetry stopped and enabled. The script itself is read-only and never changes routing, offload, Wi-Fi, services, debugfs, packages or credentials. Stop/start telemetry yourself in LuCI between runs; do not stop network services. Save results off the router before reboot.

```sh
sh /tmp/router-benchmark.sh 120 baseline native > /tmp/baseline.csv
# Enable telemetry in LuCI; wait for startup to finish.
sh /tmp/router-benchmark.sh 120 telemetry native > /tmp/telemetry.csv
```

The current script supports native V2 only; historical `v1` and `v2` arguments are rejected. Earlier shell measurements
remain historical evidence at their recorded revisions, not current
runtime qualification. No physical benchmark is required before the first
Beta installation; obtain separate device authorization first.

For the **native C agent**, use `native` for both stopped and running
windows. It recognizes the fixed daemon executable, PID and start time,
rejects ambiguous or changing identities, and measures
`/tmp/nicx-telemetry/native-v2/active/spool`, the active native scope and
the entire shared telemetry namespace separately. The bounded process
scan and descendant rechecks add observer overhead to both windows.
Missing process or allocation readings are not zero; a deleted/unreadable
named daemon or a mixed shell/native process is not a stopped baseline.
The host summary withholds native comparison deltas unless the baseline is
observed stopped and the running window has one continuous native identity.
Run the physical comparison only after separate device authorization.

On the host:

```sh
python3 benchmarks/analyze-router.py baseline.csv telemetry.csv
```

Repeat under idle, active Ethernet forwarding and active Wi-Fi forwarding using the same clients, transfers, offload configuration, channel and temperature range. Measure throughput and latency from clients separately; this harness does not simulate forwarding tests. Add an outage observation with the Worker endpoint unreachable to measure bounded queue growth and background retry behavior. Avoid interrupting internet access if it is needed for other work.

The agent RSS column sums currently alive descendants using VmRSS from proc status, counts shared pages more than once and can miss short-lived processes. Optional PSS is reported only when every captured process has a readable smaps_rollup value. Missing or raced reads stay blank, not zero. The CPU tree estimate includes the observed processes and their reaped children, and is suppressed for restarts or nonmonotonic counters. Whole-system CPU and available-memory differences are the useful comparison. Interface byte counters are exact decimal captures but include all router traffic, so they do not isolate telemetry traffic. Measure actual HTTPS traffic with an external capture or existing read-only accounting; do not label the WAN total as upload overhead. Clock-tick metadata is reported only if available; CPU percentages use the ratio of tick deltas and do not require a guessed frequency.

## Historical host fixture prerequisites

Historical shell/AWK benchmarks are regression evidence, not measurements of the current native daemon. They need a full Git checkout containing immutable revision `6af0490758eff5f786550f6dbb7bdbb3aa001006`, an ancestor of the integration trunk, and the explicit compatible baseline for each command. CI checks out full history (`fetch-depth: 0`). For shallow/single-branch clones, fetch the complete integration history from the trusted repository (or its preserved `archive/beta-premerge31-20261203/pr-29` ref) before running. Verify the revision is locally present with `git cat-file -t 6af0490758eff5f786550f6dbb7bdbb3aa001006`. The materializer verifies every pinned blob and fails closed if history is unavailable; it never fetches implicitly or falls back to current runtime files.

## Historical shell batch-sealing comparison

Run `python3 benchmarks/benchmark-batch.py 7fdecff` with the same native
jshn/BusyBox environment used by router tests. This compares the previous
agent with the hash-pinned historical shell reference on six sample records, with and without 100
critical logs, ten paired runs by default, alternating order. It checks
selected records for equality. It includes shell startup and batch staging,
not transport. Baseline must be a trusted local commit compatible with the
pinned test libraries; it executes that revision's agent.sh with the historical reference library and current test harness, so the comparison isolates batch staging rather than a complete historical checkout. On WSL2,
the initial paired run measured 20.74 vs 9.81 ms without logs and 141.66 vs
31.96 ms with 100 logs. These are fixture elapsed times, not target hardware
CPU or RAM measurements.

## Historical shell queue-trimming comparison

Run `python3 benchmarks/benchmark-queue.py c46e0db` with the same
BusyBox test shell. The script builds a fresh 240-file fixture for each
run (80 routine logs, 80 samples, 80 critical logs; 4 KiB each), forces
one, 60 or 120 file evictions, and checks both retained filenames and
drop counts for equality. Ten paired runs alternate baseline and new
order. Fixture creation is excluded; shell startup and final allocation
verification are included. Baseline source must be trusted.

The WSL2 fixture measured old/new medians of 4.76/4.60 ms for one
eviction, 53.93/8.71 ms for 60 and 97.60/10.37 ms for 120. These are local
elapsed times, not physical router CPU or memory measurements.

## Historical shell collector comparison

Run `python3 benchmarks/benchmark-collectors.py ecd0ced` with the native
BusyBox/jshn test environment. Ten alternating paired runs compare the
64-process synthetic PSS fixture that exceeds the full report budget, and
12 core samples with no dirty sparse reports (network and slow collectors
stubbed, host /proc counters read). Fixture creation is excluded. The
memory summaries must match the previous implementation exactly; core
samples check that both copies of the memory counters agree. Initial WSL2
medians were 9.33/5.69 ms for the process fallback and 105.11/59.83 ms for
12 core samples, baseline/optimized. These are fixture elapsed times, not
router CPU, memory or forwarding benchmarks.


## Historical shell log import comparison

Run `python3 benchmarks/benchmark-logs.py 3a5c42d` with the same native
BusyBox/jshn test environment. Ten alternating paired runs import one, 12
or 48 redacted JSON records, using at most 12 records per spool file.
The benchmark checks identical record content, priority and order, ignoring
the intentionally changed sequence spacing (now one allocation per log).
Initial WSL2 medians were 9.69/7.13 ms, 48.55/42.68 ms and
180.23/163.03 ms respectively, baseline/optimized. Fixture preparation is
excluded; shell startup, import and queue checks are included.
These are host elapsed times, not router CPU or RAM measurements.

## Local database retention accounting benchmark

Run `node benchmarks/benchmark-storage-deletes.mjs 5 5000` from the repo
root. It applies the actual migration chain in a disposable in-memory
PGlite database (excluding hosted cron), then alternates baseline and
statement-level delete accounting inside rolled-back transactions. Each run
inserts 5,000 synthetic raw samples with varying JSON detail sizes, then
measures only the DELETE statement. The script checks that all samples are
removed and the logical storage budget returns exactly to its original value.
The original aggregate-only measurement lacked retained raw timings. The
replacement five-pair run uses the corrected reporting harness and exact SQL
inputs from `48cc402bfbe039014c005ac4cb0eea5ffb7fa761`. The harness SHA-256 is
`1e5d9d43441487737af378603a3444b45a3fbaea6c4a21f29bb188d5b96149e4`. Local WSL2
(kernel 6.18.58.1-microsoft-standard-WSL2, 13th Gen Intel(R) Core(TM) i7-13700HX,
x64, Node v24.13.1). No hostname or device data
is included. Fixture: 5,000 synthetic rows; original migration bytes,
disposable in-memory PGlite; timings in milliseconds, rounded for this table.

| Pair | Execution order | Per-row old | Statement-level new |
|---:|---|---:|---:|
| 1 | old → new | 883.30 | 52.77 |
| 2 | new → old | 806.75 | 52.22 |
| 3 | old → new | 833.97 | 50.20 |
| 4 | new → old | 878.66 | 48.54 |
| 5 | old → new | 857.82 | 47.82 |
| Median | — | 857.82 | 50.20 |

The fresh median reduction is 94.1%.
These are local WASM PostgreSQL elapsed times, not hosted Supabase timings,
WAL measurements or physical disk savings. The harness prints full raw
samples, order, script and migration hashes, source commit (when available)
and host software/CPU details. Integration tests independently count
singleton budget updates and exercise rollback, empty deletes and foreign-key
cascades.

## Local database bulk-ingestion comparison

Run `node benchmarks/benchmark-ingest.mjs 10`. It loads the migration
chain preceding bulk ingestion into a disposable PGlite instance, alternates
baseline and optimized SQL inside rolled-back transactions, and measures the
complete ingestion RPC for a six-sample upload and a 12-sample/100-log burst.
Raw observations, logs, rollups, billing buckets and receipts must agree;
the logical budget must match the recomputed fixture row sizes. Budget-row
writes are counted in a separate untimed run. Initial medians were
7.55/6.98 ms for the ordinary batch and 18.17/11.18 ms for the burst.
The corresponding budget updates were 16/10 and 123/12. These are local
PGlite timings, not hosted latency, WAL or physical storage measurements.

## Raw storage layout comparison

`node benchmarks/benchmark-storage-layout.mjs 25920` populates two fresh
local PGlite relations with identical schema and indexes, using synthetic
four-core, two-interface telemetry with periodic larger detail objects. It
compares the duplicate memory representation against lossless compaction.
For 25,920 rows the measured total allocation was 56,598,528 versus
45,989,888 bytes (18.7% smaller); index bytes remained 3,473,408. The logical
budget estimate was 48,283,014 versus 44,861,574 bytes. Fresh relation
packing, TOAST and data distribution affect results; this is not a hosted
storage forecast. Repeated runs reproduced the relation sizes.

`node benchmarks/benchmark-ingest.mjs 20 --compact-memory` compares the
previous and compact ingestion paths with exact matching memory gauges,
warming each function before timing. Initial medians were 5.30/5.52 ms
(six samples) and 10.15/10.55 ms (12 samples plus 100 logs). It verifies
retained observations after expanding the marker, latest memory, billing,
rollups, receipts and exact logical accounting. The small extra processing
cost is a deliberate space/time trade-off. Neither test contacts Supabase.

## Raw retention cap selection

`node benchmarks/benchmark-retention-scan.mjs 10` compares the existing
window-rank cap query with count-first per-device selection using the actual
schema and indexes. The fixture starts with 25,920 synthetic rows, then
increases to 32,000. Each stage measures before and after VACUUM ANALYZE;
the second pre-vacuum stage includes previously vacuumed pages. Ten paired
runs alternate query order and verify identical selected identities. The
benchmark also prints EXPLAIN ANALYZE BUFFERS plans. Final medians (old/new):
20.21/5.09 ms and 23.66/3.06 ms below cap, 33.45/18.56 ms and 34.41/17.18 ms
above cap, before/after vacuum respectively. The vacuumed below-cap plan
used 189 shared buffer hits rather than 5,184, with zero heap fetches. In the
above-cap pre-vacuum case buffer hits increased from 6,400 to 7,848 despite
lower elapsed time. These are selection-query timings, not total maintenance
or hosted resource measurements. No hosted resources are contacted.

## Historical snapshot key-first reconstruction

This is an offline historical V1 database measurement, not active V2 qualification.

`node benchmarks/benchmark-historical-snapshot.mjs 20` loads 25,920 synthetic
four-core samples with sparse Wi-Fi, process and memory reports in a disposable
PGlite database. It compares the previous and new actual snapshot functions
under the authenticated owner role, checks identical complete results and
alternates query order. The final medians were 1.86/1.76 ms for a 15-minute
range and 7.16/4.62 ms for a two-hour range. The previous function expands
key/value pairs; the replacement ranks keys and source identities before
fetching only winning values. Results depend on JSON payload size, sparsity
and database plans; these are local timings, not hosted measurements.

## Historical APK dependency projection cache

Run `python3 benchmarks/benchmark-package-dependencies.py --runs 20` with
NICX_BUSYBOX set to the native test shell. The baseline and new collector
both source the same shell libraries, parse synthetic APK records with file
lists, and compare complete dependency projections. Fixture creation is
excluded. Final host medians (direct baseline / repeat / cache miss) were
5.65/5.90/5.91 ms for 64 packages (50,353 bytes), 16.11/5.60/19.58 ms for
512 (415,844 bytes), and 27.75/6.38/31.31 ms for 1,024 (835,307 bytes).
The small fixture intentionally bypasses the cache. Larger stable databases
save parsing work but still require a full streaming digest; changed inputs
cost more. These are not router measurements.

## Historical bounded process CPU scan

Run `python3 benchmarks/benchmark-process-cpu.py 91c0432 --runs 20` with
NICX_BUSYBOX set to the native test shell. Synthetic proc stat files and
identical preceding tick baselines are created outside the timed region.
The benchmark compares the previous cat/head/awk/sort/head pipeline with
the direct AWK reader and verifies identical ranked output and next
baseline bytes. Twenty paired host runs measured old/new medians of
4.23/4.13 ms (64 tasks), 8.27/7.58 ms (256), and 13.43/11.90 ms (512).
Results exclude actual kernel procfs costs and are not router measurements.

## Historical chart series preparation

The chart harness was retired with the V1 dashboard. The following command is
recorded for reproduction at the historical revision containing that harness,
not for execution in the current checkout.

Run `node --import tsx benchmarks/benchmark-chart-series.mjs a7ac055 100`
from the repository root. The benchmark extracts the previous pure series
function from the trusted local baseline revision and compares three CPU
series against the shared timeline implementation. It checks identical output,
including duplicate timestamps, shuffled rows, nulls and gaps, and warms
both implementations before 100 alternating pairs. Initial medians
(old / new / reused timeline) in milliseconds: 360 rows 0.220/0.089/0.028;
2,160 rows 1.184/0.507/0.168; 2,880-row stress fixture 1.604/0.684/0.224.
These measure JavaScript transformation only, not ECharts painting or
end-to-end browser performance.

## Raw CPU duration extraction cost

`node benchmarks/benchmark-cpu-history.mjs 20` compares the previous and
new actual history RPCs using a disposable PGlite database with 25,920
synthetic samples and sparse diagnostic detail. The original returned
fields match exactly; the added duration is checked on every result.
Median local elapsed time across 20 alternating pairs was 3.31/3.71 ms for
90 rows and 15.40/19.75 ms for 1,080 rows. Extracting JSON metadata incurs
read-side work; there is no extra stored column or ingestion write. These
are not hosted timings or a claimed query-speed improvement.

## CPU interval rollup accumulation

Run node benchmarks/benchmark-ingest.mjs 20 --cpu-intervals. This compares
actual ingestion before/after the duration-rollup migration, preserves all
original fields, verifies the new sums, exact logical budget and write counts,
and tests the migration against four existing legacy buckets (200 additional
logical bytes, all new fields null). Warmed paired medians: 6 samples 3.58 to
3.93 ms; 12 samples plus 100 logs 7.88 to 8.12 ms. Budget update counts remain
10 and 12 respectively. Two doubles add at most 16 bytes of value payload per
complete bucket before tuple alignment/page overhead; JSON logical accounting
has more overhead. No additional write statements. Local PGlite, not hosted
throughput. The extra read/write work is accepted for measurement accuracy.

## Upload compression and package graph storage

Run python3 benchmarks/benchmark-upload-gzip.py <exported-agent-sample.json>
with a synthetic native fixture; optional --router <authorized-ssh-host> sends
only that fixture to gzip over SSH, without modifying the installed agent.
Five runs each on the JIDU6111 verified exact decompression: base 6600/683 B,
mixed 17814/3474 B, rich 40242/3736 B. The rich fixture repeats a large sparse
report and may overestimate achievable savings; SSH wall times include
connection overhead and are not compressor CPU timings.

Run node benchmarks/benchmark-package-storage.mjs 25920 to compare a stable
synthetic 12-service graph every six versus 30 ten-second samples. Graph
reports fell 4320 to 864; logical bytes 55,458,534 to 46,980,966. Allocated
relation sizes were identical (45,981,696 bytes) under PGlite. Do not claim
physical disk savings from this result.

Run node benchmarks/benchmark-toast-layout.mjs 25920 to compare explicit
PGLZ/LZ4 and 2040/1280/1024-byte tuple targets against an already compact
fixture. All six variants allocated 45,989,888 bytes and compressed 864
rows, with identical decoded JSONB and indexes. No storage setting was
changed: this fixture demonstrates no size benefit, and does not establish
algorithm performance on hosted data.

## Greenfield storage and bandwidth comparisons

- node benchmarks/benchmark-compact-raw.mjs 25920 <exported-native-sample.json>:
  real versioned SQL codec functions, synthetic changing counters and native
  host collector shapes, exact decoded equivalence. Allocated bytes baseline
  67,674,112, interfaces-only 60,588,032, combined 53,321,728. Logical bytes
  110,450,419 to 104,022,259. These are fresh isolated PGlite allocations,
  not a prediction for hosted storage or unique historical observations.
- node benchmarks/benchmark-rollup-receipt-layout.mjs: 69,640 fully timed
  rollup rows (full four-resolution retention fixture) allocated 21,659,648
  vs 20,488,192 bytes using six narrow counters. 11,520 ordinary receipts
  allocated 2,220,032 vs 2,105,344 bytes without repeated reason text.
- node benchmarks/benchmark-ingest.mjs 20 --packed-raw: actual prior RPC
  versus new packed RPC, decoded raw rows, rollups, billing, receipt response
  and exact logical accounting checked. Six samples: 10,508/9,596 bytes,
  4.22/5.41 ms; twelve plus 100 logs: 51,215/49,391 bytes, 8.47/10.63 ms.
  Write counts unchanged at 10/12. The second fixture forces packing to
  test overhead; the real Worker skips it because savings are below 5%.
- TMPDIR=/dev/shm python3 benchmarks/benchmark-batch.py 06cb0ff --runs 10
  --measure-staging: six 1,600-byte sample fixtures with 0/100 critical logs,
  identical selected records; staging allocation at pending rename
  28,672/16,384 and 114,688/102,400 bytes. Excludes queue originals and
  process heap; instrumented timings include du overhead.
- python3 benchmarks/benchmark-diagnostic-download.py <exported-native-sample.json>:
  21 synthetic diagnostic records wrapping native collector detail, full
  JSON 254,164 bytes, metadata 5,671 bytes, metadata plus one detail 17,620.
  These are uncompressed JSON body sizes, not measured provider egress.

## V2 hot observations and detail-block layout

Run node benchmarks/benchmark-v2-layout.mjs 25920 <native-agent-fixture.json>
--batch-only (one argument per word).
The benchmark compares fresh allocations of current compact rows, split
numeric rows and bounded JSONB or gzip detail blocks. It verifies every
stored block observation and gzip round trip. With 25,920 synthetic
native-shaped observations: current 60,588,032 bytes; six-sample readable
CPU/interface JSONB blocks 30,998,528 bytes; thirty-sample readable blocks
19,693,568 bytes; sixty-sample readable blocks 18,235,392 bytes. The existing
memory marker is unchanged. Gzip variants are smaller but need decode
machinery. Local projection and point timings are not complete RPC/ingest
or hosted performance. No live mutations, migrations or new dependencies.

### Scoped V2 accounting

Run the existing compact ingestion benchmark with --uplinks=0, 1 or 2
to compare aggregate-only, WAN and dual-uplink projections without
changing the collection schedule. Example:
node --import tsx benchmarks/benchmark-v2-ingest.ts 120 <native-fixture.json> --compact --uplinks=2
Use isolated sequential runs and sufficiently long churn/maintenance
cycles for a capacity or latency claim. The two-hour checkpoint
preserves request and observation counts but is not a steady-state test.

### V2 native wall-coverage allocation

Use the same NICX_PG_BIN, optional NICX_PG_SHARE and LD_LIBRARY_PATH
as the native PostgreSQL tests, then run:

    python3 benchmarks/benchmark-v2-coverage.py

The harness creates a private temporary socket-only cluster. It inserts
400 days of synthetic quarter-hour buckets across all three scopes for
empty, contiguous and 16-fragment coverage. Reports table/index
allocation after vacuum/analyze and median owner query timings including
psql startup. It does not measure a deployed database, ingest churn,
WAL, or whole-project free-tier capacity.

### V2 native billing WAL and vacuum

Use the native PostgreSQL test environment (NICX_PG_BIN, NICX_PG_SHARE
if needed, LD_LIBRARY_PATH) and run:

    python3 benchmarks/benchmark-v2-billing-wal.py 360

The harness creates a disposable socket-only cluster and performs a
combined-only and a three-scope billing workload with real transaction
commits. Reports WAL generated and ledger relation allocation before
and after ordinary vacuum. Historical timestamps simulate six hours;
actual runtime is much shorter. The harness does not exercise the full
Worker/ingest/rollup workload or measure provider capacity.

## V2 dashboard initial overview import closure

Run python3 benchmarks/benchmark-v2-dashboard-bundle.py c5a8210 with
pinned dependencies installed. Use a trusted local baseline commit with
identical shared package, lockfile and root/dashboard dependency config.
Build baseline from a temporary archive and current dashboard source
using identical synthetic API settings. Sum each unique JavaScript
asset in the Vite manifest's static entry, authenticated-workspace and
initial V2-overview import closure; gzip each separately at level 6.
Temporary builds are cleaned automatically, no hosted connection.

At c4f805e, baseline 723,381 raw/213,734 gzip bytes vs candidate
559,964 raw/166,292 gzip bytes, saving 163,417 raw/47,442 gzip bytes.
The 22.2% compressed JS improvement measures cold static code closure,
not browser cache, CSS, complete site size, network throughput, or CDN
egress. Chart chunk warning remains. Browser fixture test independently
verifies lazy module loading and structural read counts.

## Native V2 mixed ingest and retention churn

With the native PostgreSQL prerequisites described in v2/README.md and the router fixture prerequisites, generate a synthetic sample using
tests/router/export_sample.py. Run:

    python3 benchmarks/benchmark-v2-mixed-native.py /path/to/agent.json --minutes 360 --baseline 73ee17b

The benchmark reuses a disposable socket-only native PostgreSQL cluster,
generates identical validated/redacted periodic and event batches for
both schemas, and uses three historical 4/2/0-day boot cohorts for one
device. Each upload commits separately. It resets synthetic minute
rate windows and ages receipt timestamps explicitly, verifies exact
replay and pruned identity rejection, scoped byte and rollup sums,
reclaim convergence, retained slot visibility and owner history reads.
It reports heap/index/TOAST allocation, WAL generated/retained, vacuum
and query timings. Optional trusted baseline is SQL-only from a local
Git commit; no hosted database URL or real credentials are accepted.
Use --minutes 10 for a smoke run, 360 for this measured comparison,
and --uplinks 1 or 2. No diagnostic request workload in this benchmark.

At d4ea64c, using the earlier synthetic native fixture with SHA256
5d3e949781b0e23092e450f4ea1e3dbcfb9641c65d0340e0f840c0f1da863eb1,
PostgreSQL 18.6: each variant 43,167 observations, 1,080 uploads,
26,241,288 serialized bytes. First-cohort unreferenced detail slots
13,284 -> 0 (7,542,943 logical JSON bytes); block relation allocation
1,826,816 -> 319,488 bytes after vacuum. Final all V2 relations
18,767,872 -> 17,244,160 bytes (8.1% reduction), generated WAL
58,101,528 -> 58,408,544 bytes (+0.53%), first reclaim elapsed
244.274 -> 287.980 ms including psql, final-cohort ingest p95
14.521 -> 14.480 ms. Retained WAL segments 83,886,080 bytes in both.
WAL includes fixture resets/aging. Actual provider storage, long-term
steady-state quota, real multi-day soak and full 400-day mixed
retention are not established. Regenerated fixtures may differ.

## Native V2 registration metadata ceiling

    python3 benchmarks/benchmark-v2-registration-capacity.py

Use native prerequisites from v2/README.md. Disposable socket-only
cluster, one synthetic device, 32,768 distinct boot/producer identities
and 21 watermarks/producer (688,128). Bulk fixture insertion is not
normal admission; VACUUM ANALYZE then measure actual relation+index
allocation, status/limit lookup and known retry. No live credentials
or DB URL. At d555d96, PostgreSQL 18.6: 7,634,944 producer bytes,
4,521,984 boot-anchor bytes, 64,872,448 watermark bytes, total
77,029,376 bytes (73.46 MiB); initial 90,112 bytes. Build/vacuum
2.864s. Nine runs each, median incl psql: owner status 4.226 ms
initial/5.868 ms ceiling, cap lookup 5.579 ms, known retry 4.595 ms.
Guard denies next identity, existing active retry succeeds. Not
representative long-term churn, other relations, actual hosted
quota or multi-device headroom.

## Six-day mixed workload and packed boundary retest (2026-12-01)

Native PostgreSQL 18.6, one synthetic device. Use the same sanitized
host sample and matched baseline b4f16aa and candidate 4229ac1:

    python3 benchmarks/benchmark-v2-mixed-native.py /path/to/sample.json --minutes 1440 --ages 5,4,3,2,1,0 --full-horizons --baseline b4f16aa

The harness advances historical receipt/boot ages and resets rate/day
windows as fixture operations. Full-horizons directly populates older
quarter-hour billing boundaries and five rollup tiers. It is not
historical telemetry, actual time passage, or whole-project/hosted
capacity. Compare identical logical scope values, not physical row counts.
345,318 observations and
8,640 batches each, final V2 allocation 169,074,688 -> 154,304,512 B;
boundary relation 40,681,472 -> 25,837,568 B and 114,624 -> 38,208 rows.
WAL incl fixture operations 576,250,224 -> 528,231,976 B. All exact
mixed-workload scope totals validated; decimal 150 MB gate still fails
(150 MiB passes, not a substitute). Full project/steady state and
other capacity gates remain open.


## Packed receipt, raw detail and quarter-hour scope retest

Reproduce with the same synthetic fixture:
    python3 benchmarks/benchmark-v2-mixed-native.py /path/to/sample.json --minutes 1440 --ages 5,4,3,2,1,0 --full-horizons --raw-reference --baseline 4229ac1

At c7d01e3 (clean), PG 18.6, whole database 163,600,063 -> 133,674,687 B;
V2 relations 154,271,744 -> 124,362,752 B. Equal-info inline row reference:
175,635 observations, zero mismatches, candidate raw 77,946,880 vs
128,114,688 B (39.159% reduction). 21-repeat p95 raw 25.667 -> 28.495 ms,
day rollup 0.545 -> 0.675 ms, full-horizon combined billing
146.302 -> 176.976 ms. Last two exceed the 20% target. Generated WAL
671,394,272 -> 672,380,968 B includes fixture aging and reference build.
One day 35,132,526 JSON B and 4,341,494 selected compressed B.
This is not yet a full eight-day receipt horizon, rolling sustained
churn or actual provider quota proof. Use a fixed synthetic fixture for matched comparisons. No retention reduction.


## Clocked mixed workload (V2-17)

    python3 benchmarks/benchmark-v2-mixed-native.py /path/to/sample.json --minutes 1440 --ages 9,8,7,6,5,4,3,2,1,0 --rolling --clocked --full-horizons --stress --project-stress --raw-reference --baseline 4229ac1

Disposable test schema only: identical SQL clock substitution in both
variants; fixed observation epochs, native receipt timestamps, actual
five-minute maintenance calls, no ordinary rate/day counter resets.
Real SQL transactions and native vacuum; elapsed days accelerated,
not a physical or hosted soak. Post-workload stress still uses explicitly
seeded quota counters and synthetic historical metadata. The prior
eight-cohort mutation-based run allocated 177,338,047 B candidate
whole DB, with 16.222% raw reduction (fails gates). Ten x ten-minute
clocked smoke passes exact expiry, replay, scopes, event caps and
project guard checks; this sparse workload is not the allocation gate.

At exact clean 8b889df the full ten-day clocked command above completed: whole DB 209,131,199 -> 181,720,767 B, candidate raw 112,918,528 vs 129,425,408 B equal-info inline (12.754%, 178,293 rows, zero mismatches); both storage gates fail. All matched chart p95 and project/expiry/event checks pass. WAL 1,033,998,144 -> 911,321,432 B. Native autovac only once for observations in each variant; accelerated SQL time does not accelerate native autovacuum scheduling. These are local synthetic measurements.

Native vacuum tuning 3bf4031: add --fast-autovac to the clocked full command above for an identical 1s launcher on both private variants. Ten-day matched whole DB 191,821,503 -> 151,238,335 B; raw reduction 35.747%, all chart p95/stress guards pass; total whole-DB target still fails. No hosted configuration changes.

V2-17 checkpoint ebaca4e: full matched 10-day narrow boot-key database 139,679,423 B, raw 35.839%, chart day p95 +26.26% fails; exact/stress/physical guards pass. 261d110 typed rollup JSON and fixed 3x51 reads per chart, pooled p95 with all samples, require full gate. Preserve 150 MB/35%/20% and independent hosted verification.

**V2-17 local accepted d585d40**: full clocked --fast-autovac --full-horizons --stress --project-stress --raw-reference command above (same fixture and 4229ac1), whole DB 183,629,503 -> 139,327,167 B, raw 35.908% (178,293 retained, zero mismatches), 153 pooled reads/chart max +14.61%, WAL 1,033,851,784 -> 905,374,888 B. 2 MiB provisional V2-15 reserve; extend full-horizon rich fixture, measure final whole DB and ingress/WAL and preserve all gates. Hosted acceptance remains separate.

**V2-15 full rich history candidate (b44e0c2):** repeat original matched 10x1440m clocked command above with same fixture and 4229ac1; automatic rich schema detection adds all five rich families to synthetic historical horizons, checks independent wire count/sum/extrema across actual ingested tiers before fixture population, and queries all 25 new chart combinations (153 samples each). Whole DB 191,698,623 -> 140,179,135 B, raw 36.256%, zero mismatches, worst comparable chart +2.82%, final ingest p95 15.172/15.863 ms, WAL 1,040,900,032/986,007,512 B. 5,410 rich buckets, historical population increment 1,122,304 B including vacuum effects. This matched synthetic comparison is not hosted capacity or wall-clock soak. Final clean browser/build gate remains.

### Matched native rollup write amplification

`NICX_PG_BIN=... NICX_PG_SHARE=... python3 benchmarks/benchmark-v2-rollup-native.py`
runs a disposable local PostgreSQL cluster with identical accepted observations
for all six five-tier variants (1,440 transactions; 34,560 observations each).
It records per-transaction latency, WAL, HOT/dead tuples, relation/index
allocation, vacuum duration, autovacuum activity, and an observed lock wait.
The digest covers every rollup field; counts, exact traffic bytes and interval
durations are independently checked. This measures rollup-only costs, not the
complete ingestion path or hosted database usage. The fixed 100 versus 80
fillfactor comparison is deliberately not a runtime setting. Keep the default
unless matched measurements establish a benefit, and use the mixed native
benchmark for the full database capacity gate.

Native connectivity fixtures use local loopback only. The target image must permit the capture helper's effective group to use Linux ICMP datagram sockets; otherwise those measurements are unavailable, not packet loss. The agent does not modify global ping socket permissions. Physical image validation remains required.

### Native SDK feasibility workload

`benchmark-native-feasibility.py` is a loopback-only matched miniature
collector/queue/HTTPS experiment, not a production telemetry sender or a
physical router benchmark. Compile `native-feasibility.c` with the native
`core.c`, `clock.c`, and `readers.c` sources, libcurl and libm. Use the
same libcurl on the host as the curl CLI where available. Then run:

```sh
python3 benchmarks/benchmark-native-feasibility.py \
  --host /absolute/path/to/host-binary --busybox /absolute/path/to/busybox \
  --pairs 5
```

Optionally pass one or more `--target /absolute/path/to/wrapper` arguments
for AArch64 binaries executed against separately verified SDK runtime roots.
Each wrapper must forward the three fixture arguments unchanged. Target
emulator measurements are functional evidence only. The harness creates
128 deterministic CPU/memory/load snapshots in tmpfs, queues 16 at a time,
and verifies the same 128 decoded rows and eight HTTPS requests for each
implementation; a fresh local certificate and ephemeral port avoid real
credentials or services. The C spike reuses TLS, whereas the shell starts
a curl process per upload. Both bound the queue and require verified TLS.
CPU is reaped process-tree user+system time; sampled PSS/RSS sums can miss
short-lived children. Unavailable PSS/RSS samples are null; medians use only
measured runs and report their sample counts. Startup is wall time to the first sample. Absolute
native deadlines and relative shell sleeps mean wall time is not an equal
cadence latency benchmark. The full physical resource/forwarding/soak
gate still requires the actual native daemon on the target.
