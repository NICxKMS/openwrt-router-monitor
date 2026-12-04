# Compatibility and explicit limitations

## Firmware and environment matrix

| Environment | Evidence boundary | Remaining validation |
| --- | --- | --- |
| JIDU6111 Stable kernel 6.18.60 | Earlier signed packages and real telemetry verified; historical recovery evidence only | Exact V2 Beta package contents, dependency and loader checks, then owner-approved hardware installation |
| Development firmware feed | Earlier offline matching-feed and AArch64 loader rehearsals | Repeat with exact integrated V2 Beta pair |
| Host and emulated targets | Native local fixture and sanitizer evidence, not router performance | Exact final regression, controlled physical forwarding/Wi-Fi and memory measurements |
| Disposable PostgreSQL 17 | Local schema, transaction, concurrency and migration rehearsals | Exact integrated selected-schema rehearsal, then approved live readiness |
| Hosted Supabase and Cloudflare | Prior release observations are historical | Approved live schema/ledger, owner isolation, credential and producer readiness, and applicable notification-delivery checks; deferred provider measurements, physical testing and 72-hour soak during Alpha before Beta promotion |

## Requested capabilities that remain unavailable or narrower

The core monitoring pipeline is implemented, but the full original specification is not a claim that every optional diagnostic is supported. The following are explicit limits, not placeholder collectors:

- No firmware-specific PPE/offloaded-connection counter integration was established. Hardware-offloaded Linux counters may be incomplete; offload is never disabled by monitoring.
- No ath11k WCSS/QMI/DMA/ring allocation attribution or ath11k debugfs snapshots are implemented. Qualcomm PPE/EDMA counters are available as explicitly requested, bounded snapshots when exposed by the driver; candidate hardware validation is pending. Unsafe/expensive driver controls are not touched. Firmware failures can be observed through delivered logs, not guaranteed crash dumps.
- The dashboard shows bounded slab, allocation-site, page-zone, device tree reservation and per-process PSS/CPU snapshots. All-memory and exact per-driver ownership remain outside what Linux and Wi-Fi firmware expose. The RAM counter difference is visible and can change with snapshot timing. Beta 4 parent RSS and CPU are observed; full process-tree profiling and forwarding measurements remain pending.
- Wi-Fi client counters/signals/rates are bounded snapshots with salted identifiers, not complete roaming/association history, complete per-client MCS/NSS/GI coverage (up to eight detailed PHY observations per report) or every radio's firmware counters. Unknown/missing fields stay unknown.
- DNS/adblock integrations currently report available service/probe status; no package-specific query/cache/block-count API is claimed without a verified implementation. DNS browsing logs remain disabled. Adblock reload memory timelines are not implemented.
- VPN/SQM/PBR/multi-WAN package presence/status and bounded qdisc snapshots are narrower than a dedicated collector of every handshake, transfer and qdisc statistic. No private key/configuration dump is uploaded.
- Per-client-by-uplink Internet accounting is not implemented. Ethernet WAN and USB WAN interface totals are separate. WAN/USB deltas use a quarter-hour ledger with router-following or explicit IANA billing timezone; incomplete historical coverage and prorated boundary intervals are labeled uncertain.
- Internet probes provide reachability, coarse DNS timings and two-probe min/max spread. They cannot conclusively identify an ISP outage, and no bandwidth speed-test engine is implemented.
- Firmware comparison uses equivalent retained raw uptime windows and common metrics with confounder warnings. It does not establish causation or retain rich per-client/process detail for a year.
- Alerts cover offline/maintenance gaps, configured common/derived thresholds, repeated reachability failures, monthly quota, reboot/OOM/ath11k log events. Statistical memory-leak classification and every package-specific anomaly rule are not implemented.
- Telegram supports one configured owner-bound destination; email and per-user destination provisioning are not implemented. Notification delivery is at least once, with bounded retries.
- Logs use bounded server-side pagination (50 rows/page), grouping and export, not an unbounded browser log stream. Query results can have missing intervals because buffering and severity filtering deliberately drop data under pressure.
- No automatic bulk old-log archive export, provider billing API collection, percentile sketches, partitioning or installable PWA is claimed. These require demonstrated benefits before adding complexity.

## Operational limits

Cloudflare/Supabase free plans have finite resources and no guarantee of uninterrupted monitoring. Application logical-byte budgets and retention reduce consumption but are not a substitute for provider usage/billing meters. No seven-day rich10-second history promise is made inside500 MB.

No automatic cloud-to-router commands or snapshot triggers exist. All local actions use fixed allowlisted operations in LuCI. Remote configuration can adjust bounded monitoring policy, never networking, shell commands, endpoint or credentials.

RAM buffering cannot survive an unexpected reboot. A kernel panic/OOM/power cut may prevent final logs from reaching userspace/cloud. Clock-unsynchronized timelines and the chronology of never-seen old boot IDs can be inferred from receipt/uptime and must be interpreted as estimates. Host fixture data is isolated from production; the hosted project has no fabricated telemetry or enrolled sample routers.

Do not mark the physical-router and end-to-end acceptance checklist complete until these checks are performed with the actual router, owner account and delivery destination.

Historical sample averages are weighted by valid observation counts, not by
elapsed wall time. CPU duration statistics are available only for fully timed
raw observations or fully timed new rollup buckets; older rollups lack this
provenance. RAM and temperature are instantaneous gauges. Rollup
summaries describe returned buckets, whose edge coverage can extend outside
the requested range. Used-RAM percentage history uses the displayed total RAM
and is an estimate if managed memory changed over that window. No missing
intervals are imputed.

The dashboard can also show a separate duration-weighted CPU average
using raw observation durations or additive aggregates in new rollup buckets.
It is unavailable when any included valid reading lacks duration provenance,
including older rollups or detail stripped under storage pressure. The summed duration is not unique coverage:
interval overlaps, clock alignment and range-edge clipping are not resolved.
The sample average remains available independently.

## Native V2 reliability boundary

Earlier local PostgreSQL concurrency and targeted host interruption tests provide historical regression evidence; exact final V2 qualification is still required. This does not establish hosted PostgREST, whole-loop or
actual-device failure behavior. Consent opt-out on restart cannot recall
previously submitted private data; it preserves non-private observations
with unchanged identities rather than deleting entire mixed batches.
Singleton loss is idempotent within the RAM scope, but ordinary queue
losses and per-stream coverage are not yet crash-exact. Pinned data may
exceed the measured queue target. A reboot loses RAM state. See the living
V2 report for the remaining accounting, collector, UI and release gates.

### V2 coverage counters

The a927e62 candidate distinguishes per-stream missed slots, collection
failures, evictions, privacy discards, backend rejections and fenced
discards. Counts are cumulative best-effort RAM-scope snapshots, not
per-period losses, verified completeness or guaranteed delivery. Ordinary
process interruption can miss or overcount a transition, and gaps outside
attempted slots, unsupported/partial measurements, grouped log filtering
and loss of the health snapshot itself may be absent. Reboots reset RAM
counters. The current-reader log occurrence counter is separate from
grouped observations. Billing interval-duration sums may overlap in wall
time; they exclude uncertain and partially attributed intervals and must
not be interpreted as unique uptime or total coverage. Per-uplink ledger
and stronger clock provenance remain unimplemented.

### V2 WAN/USB scope limitations

The 7c20ef4 candidate accounts for the fixed wan and usbwan roles
separately, including continuous intervals lost from incomplete combined
measurements. Combined totals still exclude incomplete aggregate intervals.
Never sum combined and role ledgers; they overlap. A shared index within
one sweep is rejected, but the backend cannot prove topology, detect all
layered-interface overlap, or attest kernel/offload counter correctness.
A role change requires a new baseline; missing measurements are not zero.
The V2 dashboard supports separate revisioned calendars and
quotas for WAN and USB WAN, inheriting the combined calendar until an
explicit override is saved. Combined quota is not inherited by uplinks.
Arbitrary additional uplinks remain unsupported. Existing aggregate-only history is not
split. Separate clocks are not attested and per-scope overlap protection
does not establish unique wall-clock coverage. Additional long-term
storage and write churn require sustained measurement before release.

### V2 clock evidence limitations

The 903eacd candidate uses boot-bound NTP event evidence with a
30-minute expiry, two-second offset/duration consistency tolerance and
two-minute server-estimated boot timeline tolerance. A clock step,
stale evidence or missing proof excludes otherwise valid traffic bytes
from calendar attribution. This does not authenticate NTP or prove
clock truth. Concurrent or delayed hotplug events, small undetected
wall adjustments and unusually delayed registration may affect
attribution; actual hardware validation is required. Retained uncertain durations are
interval sums, not unique wall-clock coverage or selected-month gaps.

### V2 unique wall coverage limitations

The 0c5bc09 candidate unions reported wall intervals with inward
millisecond rounding and a 16-fragment cap per direction per scope
bucket. Fragmentation can understate coverage; the sticky flag
discloses that limitation without changing byte totals. The elapsed
denominator includes time before enrollment and absent or unsupported
uplinks; unconfirmed duration is not proof of downtime or lost bytes.
Reported clock evidence is not external attestation. A static native
400-day, three-scope fixture used 24.56 MB for contiguous coverage
and 70.62 MB with maximum fragmentation, including billing bucket
indexes, not entire database storage or steady-state bloat.

### V2 collector quality limitations

The 9734f14 candidate validates five additional collector families and
removes recognized sensitive dictionary keys. Generic detail, structural
and diagnostic content still uses best-effort redaction, not a complete
privacy proof. Failure markers can themselves be lost under pressure;
partial sources do not establish measurement completeness. Native host
output and synthetic browser fixtures do not replace actual wireless,
routing, filesystem and process-accounting validation on the router.
The stricter V2 wire requires coordinated agent/Worker
deployment. No new storage layout or sustained performance claim.

### V2 rich collector checkpoint

The e222c00 candidate adds five more typed rich collector projections.
The SQM/CAKE budget fallback can omit detail to preserve an explicit
unavailable observation rather than silently reject an oversized item.
Actual populated device fixtures, remaining collector budgets, hardware
and pressure details, structural/diagnostic privacy and complete workspace
accessibility remain unverified. Targeted axe results are not a full audit.

### V2 pressure/hardware and resource evidence

The 16d30af candidate completes typed rich periodic family projections,
but does not prove target-device source correctness, full event privacy,
or full dashboard parity. Oversized slow measurements may yield a
bounded unavailable marker at the source timestamp; marker delivery
and crash-exact loss-ledger transitions remain unverified. The native
billing-only WAL harness measures generated WAL for rapid commits, not
retained WAL, long-term mixed-ingest bloat or hosted free-tier headroom.

### V2 core/structural and notification checkpoint

The affa829 candidate adds all periodic and structural contracts. Remote
diagnostic snapshots and free-text privacy remain incomplete. The slow
failure journal guarantees idempotent ledger recovery for a published RAM
journal, not marker delivery, power-loss persistence or crash-exact ordinary
loss paths. The opt-in outbox is database-only and disabled by default.
Provider delivery, owner settings and delivery status, ordering and capacity
policy remain open. The mixed PGlite benchmark is synthetic, not a hosted
capacity or real-time runtime measurement.

## Cutover limits

The initial Alpha is a coordinated protocol-2 transition, not a mixed-version
rollout. Only retained telemetry and necessary logical device identity are
eligible for the private local-only import. Original timestamps, exact totals,
source coverage and owner association must be preserved; unsupported or
unrepresentable records require explicit reconciliation. Existing settings,
preferences and credentials are not transferred. Fresh V2 credential binding
and freezing legacy writers and reconciling all storage/deletion, object-reference and notification obligations are mandatory before activation; verify no unresolved pending or in-flight obligations.
Physical router testing, hosted testing, provider measurements and the
72-hour soak are performed during Alpha before Beta promotion, not passed.
The official release fence remains until the exact coherent candidate is
independently accepted.

The disposable local developer launcher (DEV-39) is separately unqualified
for full startup. Current selected-schema and synthetic seed/health mock
tests do not prove real service lifecycle or browser sign-in. Full
startup remains fenced; this limitation is not proof of a production
runtime defect, nor a waiver of integrated release acceptance.
