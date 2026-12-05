# Native V2 collector contract

The current native candidate is defined by the C collector and scheduler in `openwrt/nicx-telemetry/src/`, shared V2 wire definitions in `packages/shared/src/`, and native fixtures in `tests/native/`. The package transition is still in progress. The former shell collector contracts and firmware-source notes remain available at [the merged pre-retirement revision](https://github.com/NICxKMS/openwrt-router-monitor/blob/6af0490758eff5f786550f6dbb7bdbb3aa001006/docs/collectors.md); they are historical reference, not V2 configuration instructions.

## Native scheduling

Periodic streams default to interval mode. Sampling and publication are separate schedules; actual observations can be late, skipped or unavailable. Publication intervals do not imply individual network requests or guaranteed cloud delivery.

| Stream | Sample (s) | Publish (s) | Sample range (s) | Max points | Max item bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| `cpu` | 10 | 60 | 5–300 | 12 | 4096 |
| `memory` | 10 | 60 | 5–300 | 12 | 1024 |
| `traffic` | 10 | 60 | 5–300 | 12 | 4096 |
| `pressure` | 30 | 60 | 15–900 | 12 | 8192 |
| `temperature` | 30 | 60 | 10–900 | 12 | 2048 |
| `connectivity` | 30 | 60 | 15–900 | 12 | 4096 |
| `wifi` | 30 | 120 | 30–900 | 8 | 12288 |
| `sqm` | 15 | 60 | 15–900 | 12 | 4096 |
| `cake_tins` | 60 | 120 | 60–900 | 8 | 8192 |
| `process_cpu` | 30 | 60 | 30–1800 | 8 | 4096 |
| `process_memory` | 120 | 120 | 60–1800 | 4 | 16384 |
| `conntrack` | 30 | 60 | 15–900 | 12 | 2048 |
| `routing` | 60 | 120 | 60–900 | 8 | 4096 |
| `services` | 60 | 120 | 60–1800 | 8 | 4096 |
| `hardware` | 300 | 300 | 120–3600 | 4 | 12288 |
| `filesystem` | 300 | 300 | 60–3600 | 4 | 2048 |
| `agent_health` | 60 | 120 | 30–900 | 8 | 4096 |

Structural metadata, logs, critical events and explicit diagnostics are not periodic sample streams. Their registry publication defaults are respectively 1,800 seconds, 60 seconds, 15 seconds and no periodic publication. The defaults are not measured provider consumption.

## Measurement semantics

- CPU utilization uses actual observation intervals. Missing counters or changed identities do not become measured zeroes.
- Configured uplinks are accounted separately from LAN. Calendar attribution requires valid clock provenance; missing clock evidence does not manufacture calendar history.
- PSS, RSS, private resident memory and cgroup memory charges are distinct views; overlapping views are not additive.
- Native SQM/CAKE observations use supported numeric kernel counters. Configured rates are not measured throughput; missing counters remain unknown.
- Package inventory is an on-demand bounded name/version observation, with explicit partial coverage rather than inferred complete results.
- Unavailable optional measurements and private driver allocations are not inferred. No PPE offload ratio is calculated from sparse diagnostic tables.

## JIDU6111 observability integration

The [firmware observability contract at dc3989c](https://github.com/NICxKMS/openwrt-jidu6111/blob/dc3989cc9275efe1a859a4a24ca3e216453da161/docs/observability.md) is the source of truth for the Linux 6.18.65 interfaces, procd opt-in memory accounting and pinned Qualcomm driver semantics. Its build and hardware acceptance are separate. Never activate the administrator's memory-accounting marker, write cgroup controls or diagnostic sysctls, reset peaks/counters, mount debugfs, or modify boot parameters from monitoring code.

## Native V2 runtime contract

Native V2 rich-source implementation:
- Service process memory uses verified PID/start-time ancestry and separately measured procd-parent cgroup charges. Per-service CPU intervals require matching parent identity and online CPU topology; memory-controller coverage is explicit. Do not add cgroup memory to process PSS.
- Optional AdGuard Home collection reads only bounded aggregate statistics from an explicitly configured local IPv4 HTTP listener (loopback by default). The address must belong to an up local interface; the source and peer must both match it before the HTTP request. Private netrc credentials must be mode 0600, regular, singly linked and owned by the daemon. Redirects and proxies are disabled. Additional opt-in detail collects protection counters, reads query-log enabled state, and, only when enabled, projects at most 16 retained query records to response-code counts, cache coverage and mean latency. No individual records, domains, answers, addresses or timestamps leave the collector. Extended mode budgets 1 second for statistics and 400 ms for each extra request (1.8 seconds combined), with a 32 KiB response cap each; the sample is not a fixed time window or cumulative total.
- Optional CAKE autorate export uses the existing service cadence: procd running evidence and six bounded literal rates from the primary controller configuration. Dynamic shell syntax and incomplete/out-of-order bounds are unsupported; configuration is never executed. Kernel CAKE measurements remain independent. Optional existing primary-log summaries and shaping attempts use one bounded 8 KiB tail, only complete records at most 120 seconds old by router wall clock, and no raw text or reflector identities. An attempt is not confirmation of an applied rate; overlapping tail counts are not additive. Delay deltas are not RTT. No logs are enabled, written, rotated or reset by the monitor.
- Hardware memory accounts for non-overlapping measured meminfo buckets, with a signed reconciliation difference, bounded slab/allocinfo rankings, zones, buddy orders, sockets, zram and device-tree reservations. Reservation IDs are salted; raw unit addresses are not transmitted. Byte-budget truncation is explicit.
- Native privacy salt provisioning runs only through explicit enrollment; a valid existing salt is preserved, malformed or symlinked files are refused.

Native V2 local resource protection is independent of telemetry selection. A bounded
read-only memory/CPU/PSI and queue sweep runs at most once per ten seconds, without
a child process or network request. Three consecutive high evaluations (available
RAM below 5%, CPU at least 90%, queue above 80%, or measured memory PSI full avg10
at least 5%) reduce optional capture frequency and switch process memory to RSS.
Available RAM below 2% or memory PSI full avg10 at least 20% immediately withholds
optional streams, cancels optional in-flight work and cancels cloud diagnostics.
Core/accounting schedules and immutable receipt handling remain unchanged; missed
closed slots and confirmed cancelled attempts are recorded distinctly. Six healthy
evaluations (available RAM above 10%, CPU below 70%, queue below 50%, and PSI full
avg10 below 1% when previously available) release protection. Missing evidence does
not clear known pressure. Explicit adaptive opt-out resets both tiers. These are
provisional conservative thresholds pending physical acceptance, not tuned JIDU
performance results. Offline status reports effective policy, per-stream latest
attempt lag/duration/publication, reason/emergency, queue allocation, loss and
uncertainty, and actual last verified direct telemetry receipt encoding (null for
unknown/recovery). It reports allocation, not process-tree PSS or wire bytes.

### Native V2 runtime memory: controlled state versus total RAM

The native agent targets 2 MiB of combined transient RAM state (not total process RSS/PSS). A bounded, simple design is preferred to allocator replacement or reduced telemetry/TLS coverage merely to hit that engineering target. No fixed replacement ceiling is implied.

- Queue: at most 128 records and 512 KiB allocated item pages; 128 KiB reserved for accounting/critical priority. Admission checks rounded allocation and immutable pending records cannot be evicted. Single pending body at most 80,000 bytes, streamed from verified file descriptors; no second complete body in the daemon or compressor. Atomic journals have fixed 12,064- and 1,748-byte formats; replacement files, status (8 KiB), PID and scope manifest are separate. For ordinary daemon-generated files, a conservative simultaneous 4 KiB page allowance is 667,648 bytes (includes old/new copies of both journals, status and PID, a full pending body and full queue). At 64 KiB pages the same formula is 1,245,184 bytes; it is not an inode/dentry or allocator bound. Status reports `state_bytes` as measured allocated namespace pages plus reserved status/PID pages, **not total monitor RAM**; the 2 MiB namespace guard and periodic journal audit fail closed. Externally corrupted private files are not normal generated state.
- One supervised HTTPS helper and one in-flight request; inline control at most 4,096 bytes, receipt 32,768 bytes, fixed 80,000-byte payload storage, gzip arena 160 KiB released before transfer, streaming scratch 4 KiB. Sender validates per-endpoint AF_UNIX send-buffer limits. The tested ABI permits 65,956 bytes total send-buffer/pipe allowance (including three 4 KiB pipes). One traffic child, one slow collector or diagnostic child, and one log-feed child; exact child reply at most 81,920 bytes plus one overflow-check byte, allocated only when data arrives; no unbounded queue of helpers. The slow collector and diagnostic capture are mutually exclusive.
- Per-capture source workspaces and inputs are bounded: CPU scratch 128 KiB (released before serialization), common memory scratch 32 KiB, package graph workspace at most 200 KiB (1,024 packages and 8,192 edges), 256 retained process rows, 96 service roots, 24 cgroup rows, four configured uplinks plus LAN, 16 KiB committed UCI input, and registry-specific observation sizes at most 16 KiB. Each application-managed reader uses bounded input/scan limits; JSON parse depth and receipt/frame lengths are checked. Allocation failure is handled rather than increasing limits. Application input limits are not an exact bound on libuci/json-c/ubus/libcurl/mbedTLS internal memory. Stock libubus may allocate a receive message up to its compiled 1 MiB maximum before a callback enforces its smaller collector limits; separate helper contexts can overlap. TLS retains the complete configured trust bundle and bounded connection concurrency; arbitrary changes to the trust store or certificate chain are not measured by the fixture.
- On the default enabled adaptive policy, the independent ten-second guard reacts to repeated high CPU, low available memory, pressure or queue occupancy and sheds expensive samples; critical memory/PSI enters emergency protection immediately at the next guard evaluation. The owner can disable adaptation; fixed queue, child, input and IPC limits remain. No persistent flash spool or routine flash writes.

**Historical local measurement (accepted native revision `8fd39e8`, AArch64 musl, both signed Stable and Development runtime roots).** The full-queue test used 128 records (524,288 allocated bytes), an immutable 19,024-byte pending envelope with 28 records, the full signed CA bundle plus a fixture certificate, and a real process-memory collector parsing 256 populated private process directories. Simultaneous collector, log and HTTPS roles were observed. The optional sample was shed without changing the pinned batch; SIGKILL/restart replay settled the same 28 identities. Both target roots and host ASan/UBSan passed; prior maximum typed cgroup and consent-withdrawal stress also passed. This is a synthetic source-shaped test, not a physical-router soak.

| Resource component | Bytes | Interpretation |
|---|---:|---|
| Sampled tmpfs during traced overlap | 573,440 | Allocated files, includes journal and pending |
| Guest daemon heap high water | 246,188 | Interposed allocation usable size + 32 bytes per allocation |
| Guest HTTPS heap high water | 680,975 | Full test CA store and TLS exchange |
| Guest process-memory collector heap high water | 141,360 | Real source parser, not fixture process RSS |
| Guest synthetic log helper heap high water | 288 | Not production log ubus receive heap |
| Production data+BSS (daemon + HTTPS + two capture roles) | 298,472 | Fresh hardened production ELF sections, excludes shared-library mappings |
| IPC allowance | 65,956 | Socket send buffers and three pipes |
| Illustrative subtotal | 2,006,679 | Sum of different role peaks, measured pages and component sizes, not an exact coincident whole-state peak |

The illustrative subtotal is 1.914 MiB, 90,473 bytes below the original 2 MiB target *before* stack, library internals, physical/kernel metadata, realloc overlap, actual log/traffic ubus and package/cgroup workloads. It therefore does not establish literal compliance or a new enforced total RAM ceiling. The largest individual production stack frames are 131,344 bytes (routing link errors), 37,152 (capture main), 34,128 (qdisc), 33,184 (Wi-Fi), 33,056 (AdGuard), 32,960 (receipt), and 30,976 (cgroup); nested frames and concurrent stacks are additional. Full trace uses test-only malloc interposition (1 KiB peak reporting resolution; instrumentation itself is excluded). The subtotal represents about 0.374% of nominal 512 MiB hardware RAM; this is scale context, **not measured available headroom**. Physical process-tree PSS/RSS, kernel metadata, stock-library worst cases, matched routing overhead and sustained pressure behavior must still be measured on authorized hardware before Stable promotion. They are deferred for the first Beta. Do not use host ASan or QEMU process PSS as router PSS. Retain normal trust validation and practical finite component limits rather than weakening TLS, replay, loss protection or collection to force the optimization target.

## Regression and release evidence

`tests/native/run.sh` exercises current native source. Its core, kernel memory and Qualcomm comparisons use verified historical Git inputs. `tests/router/historical_collectors.py` separately pins the AWK parser references. Those inputs are not an installation image or runtime fallback. Preserve original signed recovery packages and backups independently.

Final integrated local regression, firmware-compatible package and artifact verification, and CI remain required for the first Beta. Physical, hosted/provider and 72-hour soak checks are deferred until after initial Beta installation, not passed.
