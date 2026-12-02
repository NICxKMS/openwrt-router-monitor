# Collector contract and capability boundaries

## Reading this contract during the native V2 transition

The V1 shell agent and experimental shell V2 implementation are retained as historical compatibility and regression oracles until the coordinated native-only package transition is approved. The legacy sample envelope, command-line collectors, sparse worker cadence, shell queue files, snapshot RPC, and historical test counts below describe that historical implementation, not the current native C process or its wire schema. Do not use those numbers as current native performance measurements.

For the candidate native C runtime, the source of truth is the typed stream registry and implementation in `openwrt/nicx-telemetry/src/`, the native wire contract in `packages/shared/src/`, and the executable native fixture suite in `tests/native/`. The native-specific implementation and resource-accounting notes at the end of this document describe its separate bounds. The physical comparison and hosted acceptance remain separate release gates.

Historical oracle entry points remain executable: `tests/router/test_collectors.py`, `tests/router/test_envelope.py`, `tests/router/test_v2_agent.py`, `tests/router/export_v2_batch.py` and the shell queue/cadence/spool benchmarks. The envelope tests also cover shared management RPC behavior, which must continue after retirement. The native feasibility microbenchmark is an isolated host C versus shell experiment, not the production daemon. Preserve the exact historical source/fixture inputs and original signed V1 rollback artifacts independently; the historical shell V2 oracle is not a rollback image. Do not remove the shipped shell runtime, change the protocol default, or alter the applied migration history based on these documentation labels.

## Historical collector contract (V1 and shell V2)

All common observations use schema_version1 in `docs/contracts.md`. Missing required gauges are null; unsupported optional measurements are omitted. A zero is only a measured zero. Collection runs on the router, not in a cloud process querying its LAN.

| Collector | Default cadence | Actual source and computation | Limits / unavailable behavior |
|---|---:|---|---|
| CPU (aggregate, per-core, states and scheduler) |10s|`cpu_pct` from aggregate `/proc/stat` deltas. Non-idle excludes idle and I/O wait; guest time is counted once. CPU modes and scheduler counters share this interval. Actual elapsed time and monotonic CPU observation time are reported.|First sample, malformed/decreasing counters, topology changes or invalid total delta invalidate affected utilization; surviving core intervals may remain valid.|
| Load / common memory |10s|`/proc/loadavg`; MemTotal, MemAvailable, MemFree, Cached, Slab, SReclaimable, SUnreclaim from `/proc/meminfo`|Availability is a kernel estimate, not simply free+cache. No invented reserved-memory/slab attribution|
| Interface traffic |10s|`ubus call network.interface.{wan,usbwan,lan} status`→routed `l3_device`; sysfs byte counters and link identity|Absolute counters are decimal strings; decimal subtraction precedes numeric conversion. Unsafe deltas, counter decrease, identity changes or missing observations produce null/reset. WAN and USB WAN remain separate; LAN is excluded from aggregate WAN|
| Processes |60s|Up to 256 userspace processes; procd service roots and process ancestry, APK init-script ownership, proportional RAM and private resident estimate (USS: Private_Clean + Private_Dirty; private huge pages separate) from `smaps_rollup` when available, bounded group/member details and eight largest processes. The process report fits 10,500 bytes in one scan: reserve the largest-process list and complete group summaries first, then use remaining bytes for individual members. Scanned RSS/PSS totals and omitted-group totals remain exact for the collected snapshot. Under pressure or timeout, RSS-only fallback. Eight busiest tasks from `stat` CPU deltas keyed by PID and start time|RSS includes duplicate shared pages. PSS divides them among users. CPU is a share of total machine time and can miss tasks that exit between samples. No command lines or environment|
| RAM accounting |300s|Kernel-managed RAM, free, anonymous, shared/tmpfs, disjoint file cache, buffers, slab, stacks, page tables and other measured buckets. Also device tree RAM and named static reservation sizes|The signed counter difference is the amount these counters cannot reconcile. Device tree ranges are a separate view. Stable reservation IDs use full device-tree node names and the device-local privacy salt. IDs are omitted if the salt is unavailable. Raw physical addresses are excluded|
| Kernel memory detail |300s|Top 12 accurate allocation sites and top 12 slab caches by backing pages, zones and free-block orders, zram, swap, socket memory|Read-only and bounded. Fields depend on kernel support. Cache, allocation-site, socket and other diagnostic views can overlap|
| Extended CPU diagnostics |300s|Frequency policies and IRQ totals; the ordinary CPU sample now provides per-core utilization, modes and scheduler fields|CPU vectors cover the first 16 cores. Scheduler and IRQ fields are decimal strings. `procs_running` and `procs_blocked` are current counts. Interrupts, context switches and tasks created are cumulative since boot. Frequency is the policy-reported value when available|
| VM counters / PSI |300s|Selected pgfault, pgmajfault, swap, OOM and reclaim counters from `/proc/vmstat`; readable CPU/memory/IO pressure files|Cumulative VM/PSI totals are strings. A missing PSI file is unavailable, not zero pressure. Unreported values remain unavailable|
| Temperature / storage |300s|Up to16 thermal zones and `df -k` for `/overlay` and `/tmp`|Temperature range validated; thermal_zone0 is the common top-level temperature, without assuming its sensor label means CPU. No raw NAND writes or flash probing|
| Firewall / conntrack |300s|Conntrack count/max sysctls and two allowlisted UCI flow-offloading flags|Configured software/hardware offload does not prove hardware is currently forwarding flows. No conntrack table or firewall configuration export|
| Service health |300s|Persistent daemon `init.d SERVICE running` checks; firewall4 uses a bounded, read-only `nft list table inet fw4` presence check; AdBlock Fast uses only the allowlisted procd `data.status` enum; AdGuard Home uses its daemon status|A successful policy application is distinct from a persistent process. Services without executable init scripts are omitted. Failed or unavailable checks for installed services are null. Firewall4 and AdBlock Fast expose reason details in `service_checks`. A missing fw4 table, a known stopped/failed AdBlock Fast status, or a confirmed stopped daemon such as AdGuard Home returns false|
| Board / firmware inventory |Startup|Allowlisted `ubus system board`: model, kernel, release version/revision/target/description; agent version|Enrollment also sends the read-only board model when available. No serial, board MAC, hostname or complete ubus response. Stable inventory is carried in the boot envelope|
| Wi-Fi / stations / survey |30s|Optional `iw dev`, up to4 interfaces; station dump signal, byte strings, retries/failures/rates, bounded successful station dumps, up to24 uploaded clients total; in-use survey active/busy/frequency/noise; interface frequency/width and global regulatory country|No assumptions about vendor PPE or ath11k private ABI. If iw is absent, explicit unavailable capability and empty radio list. Absent signal/byte/rate/retry fields stay absent; signal averages include only measured signals and an explicitly reported zero stays zero. Station counts cover successful bounded dumps; client detail is capped to24 total; per-client byte counters are not per-uplink accounting|
| Internet hints |30s|Background, two bounded pings per supported IPv4,IPv6 and current IPv4 gateway; one fixed `example.com` lookup|Family omitted if its tool is missing. Available means a probe executed, reachable reports result. ICMP filtering is not a diagnosed ISP outage; DNS time includes cache/local resolver work. Jitter is two-probe max-minus-min, not statistical jitter|
| Logs |Continuous /5s grouped flush|Current-position `logread -f`, severity0–7, local grouping after privacy filtering|100 occurrences/5s with20% reserved for later critical messages,12 groups/5s with low-priority eviction, four16KiB staging slots. Burst drops are counted. Trusted UTC first/last times only after NTP quality marker; otherwise null|
| Snapshots |Local explicit request only|Cached memory/detail, interface or Wi-Fi JSON; `apk info -v` or `opkg list-installed`, at most8KiB package text|Requires local diagnostics_enabled and current cloud diagnostics permission. Each request includes a UUID; RAM feedback tracks queued/uploading/retrying/uploaded/failed and rejects concurrent active requests. Uploaded requires accepted:true plus diagnostics_accepted:true and the matching diagnostics_request_id in the persisted server receipt. Explicit rejection is failed; unknown/mismatched receipt remains retrying with the immutable batch preserved. Only enum choices, never user paths/commands; entire diagnostic object remains below16KiB|

Core samples carry CPU, memory and interfaces each interval, with current breakdown gauges in the typed sample columns (and a compact `detail.meminfo` marker when all seven are present) and the complete bounded CPU interval in `detail.cpu`. `cpu_uptime_s` marks the CPU read independently of the later network read; `cpu.window_s` is the elapsed monotonic interval, not the configured cadence. Slow groups carry only when freshly collected, with separate monotonic metadata: `detail_uptime_s`, `processes_uptime_s`, `wifi_uptime_s`, `connectivity_uptime_s`. Latest views must preserve earlier slow groups and their timestamps when a subsequent sample contains only CPU and common meminfo. A history chart must not imply the slow groups were measured at every10s tick.

The `cpu.core_modes` arrays follow user, nice, kernel, idle, I/O wait, hardware IRQ, software IRQ, steal, guest, and guest-nice order. The sum is approximately 100% after rounding. `memory.accounting_kb` omits the difference if essential counters are missing. Swap-cache pages can have anonymous mappings and are shown separately in `memory.kernel_kb`. Firmware reservations, allocator attribution, and process PSS answer different questions and cannot be added to the RAM ledger.

A representative detail structure is:

```json
{
  "cpu": {"cores": {"cpu0": 12.5}},
  "memory": {"vmstat": {"pgmajfault": "21"}, "psi": {"memory": {"some": {"avg10": 0.2, "total": "125000"}}}},
  "processes": [{"name": "dnsmasq", "pid": 123, "rss_kb": 2048}],
  "wifi": {"available": true, "radios": [{"name": "phy0-ap0", "stations": 1, "signal_avg_dbm": -51, "frequency": 5180, "width_mhz": 80, "clients": [{"client_id": "opaque-local-salted-id", "signal_dbm": -51, "rx_bytes": "12345678901234567", "tx_bytes": "10", "tx_retries": 2, "tx_failed": 0, "rx_rate_mbps": 600, "tx_rate_mbps": 600}], "survey": {"active_ms": 1000, "busy_ms": 120, "noise_dbm": -95}}]},
  "connectivity": {"ipv4": {"available": true, "reachable": true, "latency_ms": 14.2, "loss_pct": 0, "jitter_ms": 1.4}},
  "firewall": {"conntrack_count": 123, "conntrack_max": 65536, "flow_offloading": true, "flow_offloading_hw": false},
  "services": {"dnsmasq": true, "https-dns-proxy": true},
  "thermal": [{"name": "thermal_zone0", "temp_c": 56}],
  "capabilities": {"psi": "available", "ppe": "unavailable: no stable driver-independent counter ABI"},
  "detail_uptime_s": 100,
  "processes_uptime_s": 100,
  "wifi_uptime_s": 100,
  "connectivity_uptime_s": 100
}
```

This example is documentation, not seeded production data. Raw IPs/MACs are not sent in Wi-Fi IDs. IDs use SHA-256 over a local256-bit random salt, the address and the salt again, truncated to128bits. If the salt or SHA-256 implementation is missing, client records are omitted. Names/SSID/lease hostnames are not collected, so a dashboard must use optional owner-provided client labels rather than reverse the IDs.

## Local firmware-source verification

The actual local build tree was inspected, rather than assuming a generic ath11k interface:

- `openwrt/build_dir/target-aarch64_cortex-a53_musl/ubox-2026.11.15~b0635f42/log/logread.c`, lines399–404, sets stream1 and lines0 when `-f` is used without `-l`. This starts with future messages instead of a full buffer replay.
- `openwrt/package/utils/busybox/files/ntpd-hotplug` forwards ACTION plus ntpd environment into hotplug.ntp; the local BusyBox `networking/ntpd.c` emits stratum, step, periodic and unsync events. The package hook uses stratum1–15 only.
- The target BusyBox `.config` enables awk, timeout, sha256sum and du but disables stat and od. coreutils-stat is therefore an explicit dependency; kernel random UUIDs supply retry jitter without od.
- `openwrt/build_dir/target-aarch64_cortex-a53_musl/linux-qualcommbe_ipq95xx/mac80211-regular/backports-7.2/drivers/net/wireless/ath/ath11k/debugfs.c` registers `fw_stats/pdev_stats`, `vdev_stats` and `beacon_stats`. Those code paths request firmware stats through `ath11k_mac_fw_stats_request`, and other debugfs entries control tracing or dump device memory. The agent does not read or modify them. No debugfs mounted-state assumption is made.

The local firewall4 init script applies/flushes rules through `fw4` and has no persistent daemon. AdBlock Fast1.2.4 source reads/writes `service.list {name:"adblock-fast"}`→`data.status`, with `statusSuccess`, `statusStopped`, `statusFail` and intermediate states. The collector reads only this enum, not the accompanying errors, messages, domains or configuration.

PPE acceleration ratios, complete attribution of all physical pages, dnsmasq query counters without query logging, per-client-by-uplink attribution and driver firmware crash dumps are currently unavailable. Their absence is intentional and must not be rendered as measured zero or active capabilities.

Network interrupt diagnostics read only selected Qualcomm/network interrupt action names from /proc/interrupts with per-core cumulative counts and reset-aware interval changes; no PCI addresses are transmitted. CAKE/fq_codel queue statistics use read-only tc -s qdisc show (optional tc), bounded to twelve queue entries, reporting counters since qdisc creation. No qdisc or IRQ settings are modified. Package dependency relationships use the bounded APK installed metadata and procd service ownership. They identify separately running dependencies with exact installed names; unresolved virtual dependencies and scan limits are disclosed. Inclusive related-service PSS is not additive across groups. Firmware-private driver allocations remain unavailable unless a documented read-only interface exposes them.

The agent reports the OpenWrt system IANA timezone (UCI system.@system[0].zonename), refreshed with inventory/detail and attached to base observations. POSIX TZ strings are not guessed. All observation times remain UTC. Missing or invalid IANA reports use a clearly identified UTC fallback.


## JIDU6111 observability integration

The [firmware observability contract at dc3989c](https://github.com/NICxKMS/openwrt-jidu6111/blob/dc3989cc9275efe1a859a4a24ca3e216453da161/docs/observability.md) is the source of truth for the Linux 6.18.65 interfaces, procd opt-in memory accounting and pinned Qualcomm driver semantics. Its build and hardware acceptance are separate. Never activate the administrator's memory-accounting marker, write cgroup controls or diagnostic sysctls, reset peaks/counters, mount debugfs, or modify boot parameters from monitoring code.

The first integration change transmits CPU states, cores, scheduler and actual observation timing from one ordinary collection, rather than discarding the fast CPU detail and using a second slow CPU baseline. This changes raw payload volume; the existing sample detail bound remains in force. Slow groups too large even for an otherwise empty sample are counted as dropped rather than retried indefinitely. Other slow groups retain independent collection timestamps and are merged in the existing latest cache. Per-core history/rollups are not yet implemented. USS is estimated from private clean/dirty mappings; missing fields or unverified task identity remain unknown, and separate private huge-page fields are not included. Group PSS and RSS retain their previous distinct semantics.

| Coverage | Current integration status | Next action |
| --- | --- | --- |
| Aggregate / core CPU, modes, scheduler | Fast sample and coherent interval implemented | History, weighted rollups and scheduler rates |
| Process PSS / private memory | USS estimate from existing bounded rollup scan | Better scan quality, package/service attribution and overhead measurement |
| Native service CPU / charged memory | Parent cgroup counters with verified procd PID membership, interval deltas, conditional memory and coverage | Expand instance/pressure/I/O details, benchmark, validate both firmware profiles and opt-in activation |
| Capability inventory | Allowlisted running config, firmware marker/radio, separate runtime capability state | Expand driver and optional-tool probes; validate on physical firmware |
| PSI / VM / zram / slab | Sparse adaptive 30-second activity with interval deltas, ZRAM efficiency and net slab changes; slow allocator snapshots retained | Historical rollups, faster pressure-alert input, per-cache trends and hardware overhead |
| Networking | Traffic, explicit-ID softnet and softirq intervals, IRQ affinity, RPS/XPS, conntrack events, CAKE rates/backlog/tins and synchronized probe history | Hardware validation; verified Ethernet link error statistics |
| PPE / EDMA / Wi-Fi | Bounded explicit PPE/EDMA snapshots, recent channel utilization and association intervals, coverage counts | Runtime fixture and overhead verification; extended wireless link diagnostics |
| Monitor health | Verified service CPU/RAM coverage, worker durations and completion counts, request-body bytes and queue drops | Actual wire/storage and hardware forwarding overhead |
| Cloud / dashboard / LuCI | Sparse timestamp validation, on-demand service history, corrected storage estimates, frozen history reuse, structured hardware snapshots | Time-weighted histories, physical storage/request cost, complete UI and security review |

No firmware upgrade, administrator opt-in, device write or production migration is part of this change. Existing signed package releases and UI PRs remain separate. Validate the integrated candidate against both radio profiles, with the memory controller inactive and (only when explicitly authorized) active, before any release. The current tests establish fixture correctness, not physical-router overhead or production compatibility.


### Native service resources and capability discovery

The normal process collection reuses its existing procd root PID mapping. The native collector verifies each mapped PID's start time around its cgroup membership read and accepts only the pinned /services/<service>/<instance> layout. It deduplicates instances, reads each selected **parent** once and never adds its descendants' totals again. The parent directory identity (device/inode) is checked around the reads and across intervals. Missing membership, a recreated parent, decreasing counters, an invalid monotonic interval or a changed observed online CPU set invalidate CPU rates. Cgroup inode reuse between observations and topology changes that occur entirely between observations cannot always be detected.

- `service_resources.rows`: at most 24 service parents, selected deterministically by name from at most 256 validated PID mappings. Discovered/reported/omitted counts refer to the bounded procd mapping, not every running service. A failed or unavailable scan produces an explicit empty report; the baseline is reset on collector failure.
- `usage_usec`, `user_usec`, `system_usec`: cumulative cgroup-lifetime CPU microseconds. `window_s` is actual monotonic elapsed time for a valid CPU delta. `core_equivalent_pct` divides usage delta by elapsed microseconds; `cpu_pct` divides again by the observed number of online cores. 100% of one core is 25% of a four-core router with all cores online. CPU usage includes descendants that have exited while the parent survives. It excludes work not charged to that parent.
- Charged memory current, peak, swap, anonymous, file cache, kernel and slab fields use bytes; memory OOM events are lifetime counts. Slab overlaps kernel memory. Parent charges are not proportional resident memory and cannot be added to PSS. A readable parent and memory files for observed instance paths, with memory enabled in the service subtree and no unverified mapped root, indicate observed coverage. This is not proof of every instance's activation or historical charge attribution. Inactive/partial/unavailable states are distinct; a parent charge with partial coverage is not ranked as a verified full-service charge.
- PSS is a separate, bounded process scan. The dashboard ranks verified charged RAM or, if there are no verified charges, PSS of scanned groups with complete PSS coverage; never compare partial PSS as a complete total or sum both methods. Process and cgroup observation times differ. The service collector runs under the existing adaptive process cadence (normally 60s), with a four-second timeout and an 11,000-byte raw report bound; no new daemon or upload request.
- Boot inventory reads only an allowlisted set of running Kconfig flags, and validated firmware build marker fields / radio device-tree status when available. Missing flags are unknown, not proof of disabled support. Runtime `kernel_capabilities` reports basic PSS/PSI availability, slab/allocinfo interface exposure, memory-controller state and scheduler/delay sysctl state. These distinguish readable interfaces from successful parsed measurements and active versus inactive support. Changes are queued at the existing detail cadence; a 30-minute re-announcement recovers from lost reports or cache eviction. No full kernel config, raw addresses, private service command lines or environment are uploaded.
- The CPU-object replacement migration removes the previous CPU timestamp when a same-boot observation replaces CPU detail without its own timestamp; unrelated sparse collector groups remain cached. Existing database schema and wire version are otherwise unchanged.

Host evidence: 79 router/BusyBox tests, 153 application/Worker tests, 45 database integration tests with exported agent fixture and one schema test, typecheck, preflight and fixture production build passed. These are host/fixture results. The current router exposes native parent CPU counters but the new firmware, controller opt-in, collector overhead, storage impact and full service coverage have not yet been validated on hardware. Advanced capability probing, softnet/softirq, PSI/reclaim interval analysis, detailed service histories and device-specific diagnostics remain separate work.


### Recent memory activity

A small `memory_activity` group samples allowlisted VM counters, system PSI, slab/swap gauges and up to four ZRAM devices in a single bounded AWK invocation. It runs when the ordinary sample loop reaches its next 30-second deadline (60 seconds in adaptive mode); the actual interval can be longer. It does not rescan process mappings or slab caches, create a new daemon or add upload requests. A two-second timeout and 7,000-byte report cap reset the interval baseline on collection failure.

- The group includes its own monotonic observation timestamp and interval; reports are sparse, not copied into every sample. First observations, invalid/reversed time, missing prior fields and decreasing cumulative counters have no delta. Zero is a valid measurement. VM reclaim/swap counts are pages, faults/stalls/OOM counts are events; per-second rates divide by the actual elapsed window. Related counters can overlap.
- PSI includes CPU some, memory some/full and I/O some/full. System-level CPU full is undefined and omitted. Kernel avg10/60/300 percentages and measured-window stall percentage are distinct. Interval percentages derive from cumulative microseconds and are unknown on reset or impossible deltas.
- Slab changes are signed differences of the reported gauges, not allocation rates or proof of leaks. Logical swap used is total minus free. ZRAM reports original contents, compressed payload and actual allocated physical bytes separately, plus original/compressed and original/allocated ratios when denominators are positive. Optional same-filled, compacted and incompressible-page counters and I/O error counters are raw device statistics. No device counters are reset or assumed continuous across reset.
- The Memory page prioritizes current pressure, reclaim/fault activity, signed slab growth and ZRAM efficiency, with separately labelled lifetime counters. Slow detailed snapshots and their existing alert consumers remain in place for compatibility. This cycle does not yet change PSI alert cadence or introduce pressure/slab history rollups. Older agents retain their slow snapshot view.
- Host validation: 81 router tests, 154 application/Worker tests, 45 database integration tests with the exported agent fixture, schema test, typecheck, preflight and fixture production build. Hardware acceptance and incremental CPU/RAM/cloud storage overhead remain unmeasured.


### Recent software networking and wireless survey

- `softnet` is a sparse report at the existing adaptive memory-activity cadence (normally 30 seconds), not another upload or daemon. The pinned 15-column Linux layout uses explicit hexadecimal CPU IDs; up to 16 CPUs are reported, with invalid and omitted row counts. NET_RX and NET_TX event deltas are joined by the explicit /proc/softirqs CPU header. They are events, not packets or CPU utilization.
- Processed, dropped, time-squeeze, RPS wakeup and flow-limit counters are interval differences. Near-boundary u32 decreases are treated as probable wrap (a reset at the same boundary cannot be distinguished); other decreases are unknown. Missing CPU observations, first observations and invalid elapsed time yield unknown deltas. Queue depth is an instantaneous gauge. Hardware-offloaded traffic may bypass software counters. The two-second collector timeout and 5,000-byte report limit reset the baseline on failure.
- Wi-Fi enumeration and station dumps require a successful bounded command, not merely partial stdout. A failed station dump has no count; successful empty dumps report zero. More than four interfaces are explicitly incomplete. Signal means are weighted by the number of measured stations. Client detail is still limited to 24 anonymized records.
- Channel utilization is calculated from active/busy time differences on the same observed interface identity and frequency. Missing data, nonpositive active deltas, reset, channel change or interface recreation invalidate the interval. Cumulative survey counters are decimal strings; the UI never substitutes a lifetime ratio for recent activity. A rebind or reset entirely between observations may escape detection. Association-lifetime retry counts are labeled as such, not current errors.
- PPE/EDMA tables are not collected periodically; only explicit, consented snapshots read fixed allowlisted files. No offload ratio or flow count is inferred. No debugfs writes or mounts, configuration writes, kernel activation or physical router changes were made. The new metrics are latest sparse detail, not historical rollups.


### IRQ identity and steering

Network IRQ snapshots use explicit CPU IDs from the interrupt header, with a measured interval. Invalid rows are omitted rather than reusing prior values; first observations, counter decreases, and invalid elapsed time have no delta. Up to eight CPU columns and 24 allowlisted IRQ rows are reported. IRQ remapping and rebind between observations may escape detection.

A separate sparse `steering` group at the slow detail cadence reports requested/effective CPU lists for those IRQs and up to 48 readable RPS/XPS queue masks with coverage counts. A zero mask is a valid configuration, not a traffic measurement; no affinity or queue settings are written. Reports are bounded to 8,000 bytes and subject to the existing sample admission limits. No private driver addresses or raw interrupt files are uploaded.


### Queue and connection tracking event detail

CAKE/fq_codel snapshots retain cumulative counters, add instantaneous byte/packet backlog when reported, and include fq_codel ECN marks. Unknown, absent and malformed values are null; these measurements are not latency or inferred per-tin CAKE statistics. Read-only `tc -s qdisc show` remains bounded.

The slow hardware report also includes `conntrack_events`, an allowlisted, header-defined sum of per-CPU kernel event counters. The duplicated entries gauge is deliberately not summed; the existing count/max gauges remain separate. Aggregates are exact decimal strings within the 64-row bound, not rates, and may decrease after resets, topology changes or 32-bit wraps. An invalid row invalidates the aggregate. No connection addresses, flow records or hardware offload ratios are collected.


### Adaptive SQM and CAKE rate observation

The independent, read-only qdisc worker samples supported active queues every 15 seconds (30 seconds during adaptive pressure), or every 60 seconds when no supported queues are observed or the query fails. Scheduling may be delayed under load. It uses the existing sample/upload path, a three-second query timeout, a bounded tc capture, at most 12 queue rows and an 8,000-byte report limit. The worker is supervised by the agent and stopped on cleanup. The slow hardware collector no longer overwrites qdisc observations.

- `bandwidth_bps` is the observed kernel CAKE bandwidth option, not ISP capacity or measured throughput. External SQM autorate implementations that modify this option are supported without parsing their logs/configuration or running their own commands. Unlimited and absent settings are distinct. Kernel `autorate-ingress` is a separate mode, not proof that an external controller is running. `capacity_estimate_bps` is CAKE's reported estimate, not a speed test.
- `max_tin_avg_delay_ms` and `max_tin_peak_delay_ms` are the highest reported average/peak queue delay among traffic tins; neither is Internet RTT, and these are not traffic-weighted global averages. Missing or malformed measurements are null. Existing network throughput and probe latency are independent observations.
- The dashboard shows observed interface names rather than guessing upload/download from IFB naming conventions. A failed query explicitly replaces old qdisc data with unavailable status. No shaper tuning, rate changes, additional probing, controller integration or dependency on a specific autorate implementation is introduced.
- Sampling cannot capture every controller update; long-term rate rollups, explicit direction mapping and implementation-specific controller state require further work. The Network page queries only qdisc projections from existing owner-scoped raw observations for the last hour of the selected window, capped to 480 reports and refreshed every two minutes while live. It deduplicates collector times per boot, corrects sample delay using monotonic time, and preserves missing/unlimited/failure gaps. A qdisc report newer than a core sample header is deferred to a subsequent sample. No new table, migration, ingestion requests or retention policy is introduced. Existing raw retention and sample admission limits apply; device overhead and storage cost remain to be measured.

### SQM configuration baseline

The slow detail worker reads bounded UCI SQM queue settings (up to 12 sections). Only interface, enabled, configured ingress/egress kilobits per second, qdisc and script are emitted; free-form option strings, commands and controller files are not read or executed. UCI may include pending changes, so the baseline is not proof of active configuration. Zero means shaping disabled in that configured direction; missing/malformed values remain unknown. The dashboard only compares a uniquely observed root CAKE queue on the same configured interface. It does not guess IFB names, classify LAN-side SQM as WAN-side traffic, infer controller bounds or declare a configuration mismatch faulty. The slow collector runs independently of the faster kernel qdisc sampler.


### Monitor service overhead

The native service scan verifies the agent parent PID belongs to the pinned procd service layout before prioritizing `nicx-telemetry` in the existing 24-service bound. It does not create a new process scan, query the controller or enable memory accounting. This includes descendant CPU charged to the service even after a short-lived curl/collector process exits; CPU share uses the observed online core count. The local status reads a small atomic RAM-only summary from the existing collector and displays its observation age. The cloud CPU page displays verified service CPU and charged RAM only when observed controller coverage is active. Partial charges and unavailable membership are explicitly identified, not replaced by parent RSS or assumed zero. The parent-only metrics remain separately labeled. This is service accounting, not proof of incremental overhead relative to an agent-disabled benchmark.

### Worker health and upload body accounting

The existing five scheduled background workers publish a small atomic RAM-only record on completion. A sparse health snapshot every 60 seconds (120 seconds under adaptive pressure) reports last elapsed wall time, completed runs, nonzero exits, and last exit code, plus cumulative upload attempts and acknowledged request-body bytes. These counters reset on agent restart. A successful worker exit can still report unavailable submetrics; interrupted workers may not publish a completion record. Elapsed time includes command waits and is not CPU time. Body bytes are the prepared compressed or plain request body size for completed transport attempts after credential checks, not measured transmitted bytes; retries count again, and headers, TLS, responses and unrelated traffic are excluded. No extra upload, daemon, schema change or process scan is required. Small health and qdisc reports are admitted before larger diagnostics to reduce starvation. Queue files are copied to temporary names then atomically published, and process CPU baselines reset on restart.

### Wireless association interval statistics

The existing wireless worker records up to 24 anonymized client baselines, with the interface index, observation uptime, driver-reported connected time and decimal counters. No raw station MAC is persisted in the baseline. A recent interval requires the same anonymized client and interface identity, a nontrivial prior association age, matching connected-time progression within two seconds, and nondecreasing observed counters. Missing observations, failed dumps, reconnects, changed interfaces and counter resets invalidate intervals. Decimal subtraction precedes numeric conversion, preserving small changes in large counters. Missing driver fields remain unknown. A reconnect or reset indistinguishable at the driver's timestamp resolution may escape detection; the first observation has no interval. The dashboard distinguishes recent traffic rates, retries/failures and association totals from PHY link rates. No additional wireless commands or upload requests are introduced.


### CAKE traffic classes

The parser follows the pinned iproute2 7.3.0 text layout: three/four named tins or sequential Tin 0–7. Per-tin packet, byte, drop and ECN totals are decimal strings; average and peak delay are milliseconds. Missing or malformed rows remain unknown. Up to four queues and eight tins each are reported in a separate bounded sparse group every 60 seconds (adaptive cadence under pressure), reusing the same tc capture without another command, upload or migration. Reported tin totals are not rates, per-flow occupancy, or measured Internet latency.


Timestamped sparse worker reports are deferred if their collector uptime is newer than the core sample header, including native service reports. If atomic queue publication fails, consumed sparse reports become eligible for the next sample rather than silently disappearing. These checks do not reconstruct observations overwritten before admission, and cannot prevent loss across a full router reboot.
 A separate conservative estimated JSON storage-size ceiling of 16,000 bytes for the expanded detail object supplements the 13,500-byte wire bound; unusually dense fragments can be deferred or rejected before invalidating otherwise valid measurements. The estimate counts punctuation inside strings too, intentionally overestimating ordinary JSONB whitespace. It is not a substitute for server validation.

Connectivity probes publish independent monotonic completion timestamps and validated sent/received packet counts. Missing or malformed ping summaries and local execution failures are unavailable, not measured Internet loss. A single reply reports RTT but not spread. Disabled probes also publish a timestamp. The synchronized SQM view uses only precisely timed probe results; legacy results without per-probe timestamps are gaps.


### Optional AdGuard Home aggregates

Opt in locally with `uci set nicx-telemetry.main.adguard_stats_enabled=1` and `uci set nicx-telemetry.main.adguard_stats_port=3000` (replace the port with the actual loopback HTTP listener), commit and restart nicx-telemetry. If authentication is required, create `/etc/nicx-telemetry/adguard.netrc` owned by root, mode 0600, containing a curl netrc entry for machine 127.0.0.1 with the AdGuard Home login and password. Use a private editor; do not put the password in a shell command, UCI, cloud settings or logs. Do not disable AdGuard Home authentication to enable monitoring. The file is plaintext local admin credentials; restrict access and exclude it from shared backups. Remove the file when no longer needed.

The slow detail worker requests only GET /control/stats?recent=3600000 over loopback HTTP, no proxy, redirects or configurable URL. Four-second timeout, 32 KiB response bound, private temporary file removed on completion; interrupted temporary files are never included in reports. The API returns top domains/client addresses among other fields; fixed JSON projections extract only total queries, filtering-blocked queries and average processing seconds (converted to ms). Block percentage is calculated only for positive query counts. Missing/malformed counts and authentication errors do not reuse previous data. The API lookback is a requested window, not guaranteed complete coverage; never subtract overlapping totals as cumulative counters. No historical query logs, domain/client/upstream labels or credentials are uploaded. HTTPS-only or non-loopback management listeners and older APIs without recent support are not supported by this initial adapter. No new package dependency or cloud migration.

### Qualcomm PPE and EDMA snapshots

The local LuCI diagnostic actions PPE and EDMA are explicit, independently requested snapshots, requiring both local and cloud diagnostic permissions. The fixed file allowlist and parsers follow the pinned firmware [counter contract](https://github.com/NICxKMS/openwrt-jidu6111/blob/dc3989cc9275efe1a859a4a24ca3e216453da161/docs/ppe-edma.md). Fixtures copied from that revision are sanitized observations of the older 6.18.60 router, not new firmware hardware acceptance. Each file read is limited to two seconds and 16 KiB; oversized or failed reads are unavailable. No debugfs mount, write, reset, or periodic hardware table scan is performed. The resulting snapshot uses the existing request UUID and receipt pipeline, with start/end uptime, per-source status and explicit row counts. EDMA preserves decimal u64 strings and prioritizes nonzero error counters (not more-bit events); bounded per-source output and up to 64 rows. PPE records u32 counters and bounded gauges as decimal strings, at most eight sparse entries per table, prioritizing observed drop counters/codes. Hardware indexes are not mapped to Linux interfaces. Sparse or omitted rows are not zero. No offload ratio, flow occupancy, aggregate forwarded packet count or hardware memory attribution is inferred. The actual source interface, snapshot latency and hardware access cost remain unverified on the candidate.

### Standard interface errors and wireless PHY metadata

The slow detail worker reads /proc/net/dev once, using the standard Linux column layout, and reports at most 12 non-loopback interfaces plus the total count. RX/TX errors, dropped, FIFO, collisions and transmit carrier error counters are exact decimal strings since interface initialization. They may include grouped counters and overlapping interfaces; they are not raw MAC CRC errors, rates, or a forwarding ratio. Device-backed Ethernet (ARPHRD_ETHER, device present, no wireless marker) may additionally report carrier, speed and duplex when available; no link speed is inferred for bridges, unsupported interfaces or carrier-down links. Read or layout failure replaces the report with unavailable. This uses existing cadence and no ethtool dependency.

The existing station dump now parses last-reported HT/VHT/HE/EHT MCS, explicitly reported NSS, width and guard-interval metadata. GI0–2 retain the driver-reported code, not a guessed duration; absent metadata remains unknown. Driver rate observations are not negotiated maximum capabilities. Detailed PHY strings are limited to eight of the existing 24 reported clients, to prevent richer metadata from invalidating the entire wireless report at the sample size bound. The report includes its detail limit and observed count. Basic client traffic, signal and PHY rates retain the previous cap. The sanitized pinned firmware station fixture covers HE/VHT and legacy rates. No extra iw commands, per-packet logging, or driver tracing are used.

### WAN and WireGuard runtime state

The existing slow detail worker issues one bounded, read-only netifd `ubus call network.interface dump` (3 seconds, 32 KiB). It projects only logical interface, allowlisted protocol, L3 device, up/pending/available flags, uptime and whether the returned route array reports an IPv4/IPv6 default. Designated wan/wan6/usbwan/usbwan6, native WireGuard and other interfaces with a reported default route are prioritized in that order, at most 12 rows. The total matching count discloses truncation. Missing route arrays are unknown, not false. No raw routes, addresses, next hops or configuration are uploaded. Netifd up is not proof of Internet access, and a default route in this report is not proof of kernel policy route selection. Existing WAN byte accounting is unchanged; custom default-route interfaces are not silently added to billing totals.

If optional wg is installed, up to four up WireGuard interfaces are queried using only `wg show INTERFACE latest-handshakes` (native helper: 650 ms per interface within the shared five-second capture deadline, 16 KiB, at most 256 peers per interface). Public peer keys are used transiently to reject duplicate rows and then discarded, never uploaded. No dump, private/preshared key, allowed IP, endpoint or other configuration query is made. The report exposes counts of current peers with nonzero or zero handshake times; with a synchronized clock and no future timestamps it additionally reports counts within 180 seconds and youngest handshake age. These are snapshot observations, not a health verdict: idle peers may legitimately have no recent handshake. Failure clears the previous report. No new mandatory package, network probe, database migration or cloud request. Full mwan3/PBR policy decisions, per-peer throughput and tunnel-specific reachability remain separate future work.

The core sample checks dirty markers before attempting to claim a sparse
report, and cleans existing consumed markers in one operation. Its timestamp
and expanded-size checks share one pass over the exact captured fragment.
Memory pressure accounting uses the same compact memory report as the
uploaded sample. Process memory reporting selects its existing summary-only
fallback from the already measured process data when the full report exceeds
10,500 bytes; it does not repeat the PSS scan for output formatting. The
RSS-only fallback after a timed-out scan and the outer sample payload limits
remain unchanged. The temporary rendered report is bounded by the existing
process/group/member caps; an oversized summary can still be rejected by the
outer payload budget.

Package dependency projection can reuse a private temporary cache for APK
installed metadata between 128 KiB and the existing 4 MiB limit. Fresh procd
service roots and `apk info -W` ownership are still resolved every process
cycle. The versioned cache key combines the installed database SHA-256 digest
and deduplicated running ownership names in encounter order; PID-only changes
can reuse a report, reordered owners may cause harmless misses. Cache misses
recheck the digest before publication; detected source changes discard the
mixed report. Smaller databases and unavailable digests use direct parsing.
The cached projection is bounded by the existing 11,000-byte output limit
plus the small key, atomically written, never uploaded as a cache file, and
cleared on enrollment scope changes. The report is still published at the
normal cadence; no extra package dependency, flash write or new cloud field.
The hash is not a package-manager lock: concurrent APK changes can race the
fresh ownership query, as before. Hardware costs remain to be measured.

The process CPU collector reads the aggregate CPU line and per-process stat
records directly in one timeout-bounded AWK invocation, retaining at most
eight ranked results and the existing 512 valid-task/256 KiB input limits.
It no longer reads unrelated aggregate stat lines or sorts all task rates
in external commands. Ranking preserves the former rounded-rate and lexical
tie ordering. PID plus start time remain the baseline identity. Exited or
unreadable tasks are skipped; an invalid aggregate, timeout or failed baseline
publication clears partial rankings and resets the baseline. A new interval
is needed after reset. The reported percentage still describes a fraction of
whole-machine tick capacity, not a percentage of one core. Host fixture
benchmarks show modest savings; kernel read cost on the router remains unmeasured.

Network counter intervals require the same logical role and link identity at
both ends. A role change resets the interface delta before billing sees it.
When a previously observed uplink disappears, combined WAN gauges are null
for that transition; continuous surviving-interface deltas remain available.
A reappearing interface needs a new baseline. A missing interface is not a
measurement of zero traffic. Subsequent stable observed sets can produce
valid aggregates, but only successful observations or confirmed absence qualify as complete.
The collector preserves ubus status: code 4 or a successful down reply without
a routed device indicates absence; timeouts, malformed replies and failed
uplink counter reads suppress the aggregate until discovery recovers. The bounded per-role
netifd queries remain fresh on every collection. Baseline and public cache
are individually atomically replaced; if parsing or publication fails the
baseline is cleared and an unavailable network sample is published instead
of reusing prior deltas (or the sample fails if even that cannot be written).

### Upload compression and structural metadata

The agent starts with JSON uploads and learns gzip support only from a
successful acknowledged telemetry response in its current session. It uses
the existing optional gzip command for bodies of at least 1024 bytes, with a
three-second timeout and at least 20% savings. The canonical pending JSON
remains immutable. A temporary compressed copy is removed after transport
and on cleanup/startup/scope change; failures to compress use plain JSON.
Compressed 400/413/415 responses preserve the pending body and disable gzip
until a subsequent successful response advertises it again. Acknowledged
compression savings count the original-minus-compressed body bytes of
successful compressed uploads only; they do not measure total WAN bytes.

The package graph is checked at every existing process scan, but an identical
serialized report is published only after 300 seconds or on restart. Changes
and transitions to unavailable publish immediately. The throttle preserves
unsent dirty state; it does not establish cloud acknowledgment, and a lost
report is repaired by a later periodic publication. The heartbeat is evaluated
on collection, so slower/adaptive cadence may extend it. Historical ranges
without an included graph may lack relationship detail, and the live graph can
be older than current process gauges. Memory/CPU sampling is unchanged.

The sample batch selector now stages samples directly into pending.new,
eliminating the duplicate samples.part allocation. The queue remains
authoritative until pending publication succeeds. SQM configuration
(structural UCI settings, not observed shaper rates) is rechecked at its
existing cadence but only published on a change, status transition, restart
or 30-minute heartbeat. The timestamp reflects the published observation;
historical windows without a report may lack configuration detail.

### V2 clock provenance

V2 fast observations use fresh boot-bound NTP evidence rather than the
legacy empty marker. The same epoch must be valid at both traffic
endpoints; elapsed monotonic time and realtime must agree. Clock
evidence expires after 30 minutes. The candidate uses a one-second
capture bound and two-second offset tolerance; verify actual hotplug
cadence and runtime timing on the router. Clock failures leave
monotonic byte accounting intact but disable calendar attribution.
Legacy V1 and log clock marker behavior remains separate.
### Fair sparse observation admission

Each core sample rotates the first extended collector in the existing bounded admission order. A frequently refreshed earlier group cannot indefinitely starve a later group that fits by itself. This is a best-effort fairness policy for eligible cached observations, not a guaranteed delivery interval: failed collection, invalid timestamps, oversized reports, queue eviction and connectivity loss still create gaps. Wire and expanded-storage limits remain unchanged. The cursor is local to the agent process and has no extra I/O or cloud cost. The process-memory report is bounded in a single successful scan; an unexpected size violation produces an explicit unavailable report rather than repeating PSS collection.


### Worker deadline handling

An overdue Wi-Fi, connectivity or qdisc worker retains its due deadline while its previous invocation is still running. A new deadline is set only after the next worker is launched, using the current adaptive cadence. The process and slow-detail workers remain mutually exclusive; if both are overdue, the earlier deadline wins. This avoids skipping a full interval solely because an observation took longer than expected. It does not guarantee real-time deadlines or cancel a running diagnostic. No additional subprocess, periodic probe or configured increase in collection frequency is introduced.


### Collector lifecycle coverage

The health report includes all five scheduled workers, even before their first successful completion. Parent-local launch counters and existing child liveness checks distinguish running, due and waiting workers at the health observation. A missing completion record is counted separately from recorded nonzero exits; a malformed record has unknown totals. A worker finishing during the health snapshot can temporarily reduce the estimated missing-completion count. The dashboard shows last completion age relative to that health observation, not the present browser clock. These are session-local diagnostics, not a watchdog, live polling, or proof of individual submetric availability. No additional daemon, persistent file or upload request is needed.


### Diagnostic command deadlines

Timed collector commands and the Qualcomm snapshot file reads use BusyBox timeout with a one-second SIGTERM grace period followed by SIGKILL. Existing soft deadlines, output limits and unavailable-result handling remain in place. This protects against a diagnostic executable that ignores SIGTERM, without adding a persistent watchdog. It does not bound the total runtime of a multi-command worker, guarantee termination of uninterruptible kernel I/O, or supervise arbitrary descendant processes. Commands that change service state are outside this diagnostic policy.

### CPU rollups and bounded latest detail

CPU history retains the original sum/count and additionally accumulates valid reported CPU observation windows. A bucket uses a duration-weighted mean only when every non-null CPU reading in that bucket has a valid duration. Legacy and mixed buckets retain an explicitly identified arithmetic sample mean. Each observation belongs to the bucket containing its effective end time, so this is not exact integration across calendar boundaries or missing intervals. Instantaneous memory and temperature readings keep their existing aggregation semantics.

The latest-detail cache retains whole collector generations. Incoming groups always replace their previous generation; on overflow, newer timestamped retained groups take priority within the existing 64 KiB bound. A cache-limited marker remains for the boot after any eviction, so missing diagnostics cannot be confused with zero. No additional history tables or polling requests are required. The cloud storage mode records the last evaluated nonduplicate upload (normal, degraded or blocked), not the instantaneous database budget. Replayed receipts cannot clear a recorded blocked or degraded state.

A permitted pending diagnostic may form a diagnostic-only immutable upload when no metric or log record is ready. This does not fabricate a metric observation; the snapshot acknowledgment follows the existing matching-receipt requirement.

Package relationship collection reuses its last bounded result when the APK installed database identity, size and timestamps and the sorted running package identities remain unchanged. PID changes alone do not cause a rescan. A changed package set or database invalidates the cache; a failed or interrupted rebuild cannot publish the old key as valid. This saves repeated database parsing, not necessarily upload bytes: the cached relationship report remains eligible at the existing cadence. The cache is RAM-only.

The monitoring budget card distinguishes configured retention estimates from actual retained raw rows. The latter are read on demand through an owner-scoped RPC, with the first and last effective observations and the measurement timestamp. The observed span can contain gaps; the 30,000-row cap and existing retention policy are unchanged.

## Candidate native V2 collector and runtime contract

Native V2 rich-source implementation:
- Service process memory uses verified PID/start-time ancestry and separately measured procd-parent cgroup charges. Per-service CPU intervals require matching parent identity and online CPU topology; memory-controller coverage is explicit. Do not add cgroup memory to process PSS.
- Optional AdGuard Home collection reads only bounded aggregate statistics from the configured loopback port. Private netrc credentials must be mode 0600, regular, singly linked and owned by the daemon. Redirects and proxies are disabled.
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

**Local measurement (AArch64 musl, both signed Stable and Development runtime roots).** The full-queue test used 128 records (524,288 allocated bytes), an immutable 19,024-byte pending envelope with 28 records, the full signed CA bundle plus a fixture certificate, and a real process-memory collector parsing 256 populated private process directories. Simultaneous collector, log and HTTPS roles were observed. The optional sample was shed without changing the pinned batch; SIGKILL/restart replay settled the same 28 identities. Both target roots and host ASan/UBSan passed; prior maximum typed cgroup and consent-withdrawal stress also passed. This is a synthetic source-shaped test, not a physical-router soak.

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

The illustrative subtotal is 1.914 MiB, 90,473 bytes below the original 2 MiB target *before* stack, library internals, physical/kernel metadata, realloc overlap, actual log/traffic ubus and package/cgroup workloads. It therefore does not establish literal compliance or a new enforced total RAM ceiling. The largest individual production stack frames are 131,344 bytes (routing link errors), 37,152 (capture main), 34,128 (qdisc), 33,184 (Wi-Fi), 33,056 (AdGuard), 32,960 (receipt), and 30,976 (cgroup); nested frames and concurrent stacks are additional. Full trace uses test-only malloc interposition (1 KiB peak reporting resolution; instrumentation itself is excluded). The subtotal represents about 0.374% of nominal 512 MiB hardware RAM; this is scale context, **not measured available headroom**. Physical process-tree PSS/RSS, kernel metadata, stock-library worst cases, matched routing overhead and sustained pressure behavior must still be measured on authorized hardware before release. Do not use host ASan or QEMU process PSS as router PSS. Retain normal trust validation and practical finite component limits rather than weakening TLS, replay, loss protection or collection to force the optimization target.
