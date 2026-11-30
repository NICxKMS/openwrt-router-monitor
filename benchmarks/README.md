# Measurement evidence

Physical JIDU6111 measurements are recorded in [the initial short-run report](jidu6111-2026-11-25.md) and [the Beta 4 field observation](jidu6111-2026-11-29.md). They are limited observations under normal household traffic, not controlled forwarding benchmarks. The shell agent fixture tests and host timings remain separate evidence.

Copy `router-benchmark.sh` to `/tmp` on the router after installing the packages. Run comparable observation windows with telemetry stopped and enabled. The script itself is read-only and never changes routing, offload, Wi-Fi, services, debugfs, packages or credentials. Stop/start telemetry yourself in LuCI between runs; do not stop network services. Save results off the router before reboot.

```sh
sh /tmp/router-benchmark.sh 120 baseline > /tmp/baseline.csv
# Enable telemetry in LuCI; wait for startup to finish.
sh /tmp/router-benchmark.sh 120 telemetry > /tmp/telemetry.csv
```

On the host:

```sh
python3 benchmarks/analyze-router.py baseline.csv telemetry.csv
```

Repeat under idle, active Ethernet forwarding and active Wi-Fi forwarding using the same clients, transfers, offload configuration, channel and temperature range. Measure throughput and latency from clients separately; this harness does not simulate forwarding tests. Add an outage observation with the Worker endpoint unreachable to measure bounded queue growth and background retry behavior. Avoid interrupting internet access if it is needed for other work.

The agent RSS column sums currently alive descendants using VmRSS from proc status, counts shared pages more than once and can miss short-lived processes. Optional PSS is reported only when every captured process has a readable smaps_rollup value. Missing or raced reads stay blank, not zero. The CPU tree estimate includes the observed processes and their reaped children, and is suppressed for restarts or nonmonotonic counters. Whole-system CPU and available-memory differences are the useful comparison. Interface byte counters are exact decimal captures but include all router traffic, so they do not isolate telemetry traffic. Measure actual HTTPS traffic with an external capture or existing read-only accounting; do not label the WAN total as upload overhead. Clock-tick metadata is reported only if available; CPU percentages use the ratio of tick deltas and do not require a guessed frequency.

## Host batch-sealing comparison

Run `python3 benchmarks/benchmark-batch.py 7fdecff` with the same native
jshn/BusyBox environment used by router tests. This compares the previous
agent with the working tree on six sample records, with and without 100
critical logs, ten paired runs by default, alternating order. It checks
selected records for equality. It includes shell startup and batch staging,
not transport. Baseline must be a trusted local commit compatible with the
current test libraries; it executes that revision's agent.sh with working-tree common.sh, collectors and test helpers, so the baseline isolates batch staging rather than a complete historical checkout. On WSL2,
the initial paired run measured 20.74 vs 9.81 ms without logs and 141.66 vs
31.96 ms with 100 logs. These are fixture elapsed times, not target hardware
CPU or RAM measurements.
