# Verification evidence

Evidence recorded25 November2026. See the checklist for current deployment/hardware acceptance; local passes do not imply device installation or provider SLA.

## Automated checks

- Shared schema/API/Worker tests: actual validation, modern Supabase secret headers, streamed body caps, authentication separation, redaction, database failure mapping, notification owner isolation, orphan archive cleanup and Worker→actual PostgreSQL integration.
- Database: real embedded PostgreSQL tests for owner RLS/privileged grants, one-use enrollment, atomic dedupe, counter totals, ordering, retention, derived/event/threshold alerts, billing cycles, archive cleanup and budgets. The host-agent fixture test is optional unless `NICX_AGENT_SAMPLE` is set.
- Router:28 native BusyBox ash/awk tests with local OpenWrt host jshn. Includes counter precision near UINT64_MAX, reset detection, critical-admission during storms, immutable retries, asynchronous upload/cleanup, privacy purge, snapshot opt-ins, sparse data, enrollment201, rotation, adaptive hysteresis and critical-upload cooldown.
- Dashboard:24 component/model/data tests, including selected timezone, historical effective time, CSV control characters, paging stability, raw-retention caps, local-only controls and memory categories.
- Browser: desktop1440px and mobile390px tests with explicitly labeled simulated network responses exercise login, navigation, memory/log pages, live pause, chart loading and horizontal overflow. These fixtures are test-only and never inserted into production.
- TypeScript checks, production Vite build and Wrangler dry run.
- Production dependency audit returned zero known vulnerabilities on this date; this is not a guarantee against unknown vulnerabilities.

Commands:

```sh
pnpm preflight
pnpm test
python3 tests/router/export_sample.py > /tmp/nicx-router-sample.json
NICX_AGENT_SAMPLE=/tmp/nicx-router-sample.json pnpm test:database
NICX_BUSYBOX=/path/to/native/busybox pnpm test:router
pnpm typecheck
pnpm build
pnpm exec playwright install chromium
pnpm test:browser
```

On a standard host without the parent OpenWrt staging tools, host-jshn fixture tests explicitly skip; parser/queue tests still run. CI does not claim skipped hardware checks pass. Local build helpers keep Wrangler logs in the project rather than requiring writes to the user's global settings folder.

## OpenWrt package build

Both packages were compiled in the existing AArch64 cortex-a53 community6.18.60 tree using temporary new package links. The initial restricted run hit fakeroot's local-process communication restriction; rerunning with that helper permitted succeeded. A missing LuCI build discovery marker and rules include were corrected, then both full targets built successfully. This did not flash firmware or install packages on the router.

Artifacts are copied into `artifacts/openwrt/` with SHA-256 checksums. They are signed by this workspace's existing build key; verify it matches the installed firmware before installation. Dependencies are not embedded in these two small userspace APKs; use the matching signed feed.

## Hosted database checks

Created a new Free project in Mumbai: `whpnjrdsksgmtzgvaepx`. Applied numbered migrations in sequence. Verified all12 public application tables have RLS, only device_latest is published to Realtime, the diagnostic bucket is private, both scheduled jobs are active, and maintenance ran successfully on the actual hosted database. Initial empty database measured about12.4 MB; no actual router samples are claimed.

Security advisor reported informational missing-policy notices on deliberately service-only deny-by-default relations. These tables have no anon/authenticated grants; adding permissive policies merely to silence that information would weaken the model. Performance advisor's FK indexes were added in a new follow-up migration. Empty-project unused-index information is expected. [Advisor explanations](https://supabase.com/docs/guides/database/database-linter) describe their limits.

Physical-router resource use, hardware acceleration coverage, outage recovery, actual Auth/Realtime/notification flows and provider CPU/bandwidth limits remain measurements to perform, not results to invent.

## Live deployment follow-up

Deployed the real Worker and static assets to https://router.nicx.me. Live smoke confirms HTTPS/security headers and the actual Worker→Supabase authentication path rejects an unissued device token with401, without inserting telemetry. Direct anonymous table/RPC access is denied. The first live check exposed Workers incompatibility with redirect:error; it was corrected to redirect:manual with explicit status rejection and regression coverage. Modern sb_secret keys use apikey only. No privileged credential was printed or stored in the repository.

Final local checks at this stage:54 application/shared/Worker/dashboard tests,19 PostgreSQL integration tests plus1 schema test,28 native BusyBox tests,2 browser flows. Router access is reachable but requires the user to authenticate in their terminal. Both packages are also in the existing combined signed feed. Hosted Auth owner creation, physical installation/enrollment and delivery destinations are still pending.

Hosted owner account creation and disable_signup=true were verified. Supabase's leaked-password protection advisor remains a Free-plan limitation: that provider feature requires Pro; no paid upgrade is introduced. See https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection . Initial package-plan validation exposed missing coreutils-stat output in the combined feed; it was built explicitly and the feed was refreshed and passed an isolated signed38-package install simulation.

Physical-router acceptance progressed: user confirmed both packages installed, LuCI enrollment/Test connection succeeded and dashboard observations appear. Independent hosted query verified one actual device, consumed enrollment code, increasing samples, reset-aware WAN/LAN counters, minute/15-minute/hour/day rollups, one WAN daily total and IPv4/IPv6/gateway/DNS probes. First observed snapshot reported CPU1.854%, usable RAM444272KiB, available RAM156284KiB and49.3°C; these are router-state readings, not measured agent overhead. PSI is reported unavailable on this firmware. A one-shot firewall-service status probe is being corrected after live validation.

## Release 2 hosted acceptance — 2026-11-25

68 application/shared/Worker/dashboard checks, 20 PostgreSQL integration checks plus one schema check, 42 router/host checks, and six desktop/mobile browser checks pass. The router tests also pass using jshn independently built from pinned official libubox source, so fresh-checkout CI does not silently skip the envelope tests. Signed release2 APK dependency closure passed with trusted keys: 38 packages /4498 KiB in an empty simulated database.

Both actual-router packages upgraded from1.0.0-r1 to1.0.0-r2; existing configuration, device credential and privacy salt were checked unchanged without printing their contents. A real memory snapshot progressed from queued to uploaded, and its request UUID matched a stored diagnostic and a durable positive database receipt. The deployed Worker version is recorded in deployment-state.json. This verifies the action path; it does not establish long-term reliability or controlled routing/Wi-Fi impact. Telegram setup was deferred by the owner.

## Pre-merge review validation — 2026-11-25

Independent review identified and corrected six concrete issues: lost form values under disabled controls, stale query exports, potentially destructive cleanup after uncertain archive registration, non-atomic network snapshot reads, alert continuity with slower local/adaptive cadence, and device deletion with active threshold-rule alerts. Regression cases were observed failing before their fixes. Fresh checks pass:74 application tests,27 PostgreSQL integration tests plus1 schema check (host fixture enabled, no skips),46 BusyBox router/host checks,6 desktop/mobile browser checks, typecheck and production build. Both release3 signed APK packages built; an isolated trusted-feed simulation resolved38 packages /4499KiB. This is source/build evidence; deployed release2 and migrations001–006 remain separately recorded.

## Coordinated production cutover — 2026-11-29

Production runs source commit f55f0567eea603e6e07e19c154a90b7b5fef6760, Worker version 88bcf0a5-4c4d-40c7-b71b-b45dfa038af1 and router packages 1.1.0_beta4-r1. Both signatures verified on the physical router. Required repository CI passed. Local verification: 142 application/Worker, 43 database/schema, 75 native router, 39 Python tooling and 16 Chromium desktop/mobile checks (315 total). All review threads were resolved at the time of this check.

A private full logical dump (6.2 MiB compressed), archive-read verification and SHA-256 manifest preceded a rollback-only rehearsal and atomic schema/data cutover. A full restore into another project has not been tested. All 19 schema migrations are recorded. At commit, the existing router/owner and credential hashes were unchanged; 25,787 raw samples, 6,583 rollups, 644 log rows, five diagnostics, two boot sessions and five original UTC daily rows were preserved. The separate offline migration reconstructed 288 quarter-hour billing buckets using retained raw deltas; the original daily totals are also archived in a private CSV. Expired raw samples cannot be recreated. Normal age retention continued before and after cutover. The production database has no external Storage objects at backup time.

After credential replacement the router confirmed three accepted uploads and zero failed uploads, a successful connection test, 1,648 KiB parent RSS and 0.099% parent-only CPU share. These are a user-reported instantaneous status, not total agent resource costs. Independent hosted queries confirmed new accepted samples on the same device and boot ID, automatic Asia/Kolkata billing timezone, advancing latest state and billing buckets, and 14 package dependency groups. The database was approximately 70 MB in early post-cutover observation, including provider/catalog and existing data. New row sizes from the initial 45-sample window averaged 2,087 bytes versus 1,376 for older rows (not matched steady-state workloads or physical index/TOAST costs). No conclusion about long-run storage growth follows from this short sample. HTTPS/security headers, anonymous rejection, RLS, private bucket, latest-only Realtime publication and scheduled maintenance were verified. Long-duration acceptance, authenticated browser/Realtime interaction, full restore rehearsal and matched forwarding/CPU tests remain separate.

The PR remains unmerged. Beta database has 19 migrations; isolated Beta Worker deployment still requires its own backend secret. No Telegram destination is configured.

### Beta 4 physical-router follow-up

Direct authorized SSH confirmed the installed packages, credential directory mode700 and three-line token mode600, successful connection test, 32 uploads without failure/drops and no procd respawns before measurement. See the [Beta 4 benchmark](../benchmarks/jidu6111-2026-11-29.md) for the two approximately one-minute household-traffic windows. Monitoring resumed successfully after the stopped baseline. A new memory snapshot was acknowledged by the router and its exact UUID independently matched the production diagnostic and positive durable receipt. PSS is unavailable on this firmware. Controlled network-load and actual outage recovery tests remain pending; no network disruption was introduced.

### Production historical recovery and UI audit — 2026-11-29

An isolated local PostgreSQL restore of the original pre-cutover backup verified all 20 archived application tables by exact row counts (including 25,806 raw samples, 6,583 rollups, five original daily rows, one device, one credential, and one owner identity). Managed Auth/Storage/extension restoration was not tested. Replaying the committed cutover after reproducing the recorded 19-row age-retention difference recovered exactly 288 quarter-hour buckets and 109,843,868,054 RX / 6,688,479,955 TX bytes, matching the original cutover log. New uploads with pre-cutover observation timestamps were found; subtracting the present-day ledger would therefore have been incorrect.

A new checksum-verified production dump and rollback rehearsal preceded an atomic additive schema and offline import transaction. The canonical five imported day-precision records preserve 165,772,731,631 original observed bytes; the frozen overlap is 116,532,348,009 bytes; the net historical reconciliation is 49,240,383,622 bytes. The live ledger and device identity were verified unchanged inside the transaction. Both environments have 20 schema migrations. Beta has no imported production rows. Owner/non-owner access tests and deny-by-default anonymous access passed. The authenticated owner can reconstruct retained Wi-Fi, memory and process fragments from the same historical boot/window; expired raw detail remains unavailable. The daily chart has its own date range and separate UTC import presentation, and full history reads paginate the provider row cap. All 145 application, 45 database/schema, 42 tooling and 16 browser tests passed; browser checks include automated accessibility and desktop/mobile fixture interactions. These are not a full manual assistive-technology audit or a signed-in live browser interaction.

A short real transport-failure experiment on the router used an unreachable loopback HTTPS proxy only for the telemetry process. Seventeen observations preserved one immutable pending body; five failed attempts, 97-second maximum backoff, 100 KiB peak queue and no drops were observed. The restored normal service accepted the batch once and the cloud offline alert opened and resolved. Household WAN and Wi-Fi settings were unchanged. A real full WAN outage/reboot and matched forwarding benchmarks remain separate.

### Historical follow-up deployment — 2026-11-29

Production dashboard built from ee0ebffcf1fae1784331187dae27133f794b11ee; Worker version 84988aa8-5144-4de6-97a2-e75cb37c8ff5. Router package, Worker source, shared protocol and 20 database migrations unchanged. The verified frozen overlap CSV was imported in a rollback-only production rehearsal: zero rows inserted, all five original totals and overlap amounts unchanged. Hosted read-only permission checks passed. Missing calendar dates are blank, coverage is observed hours rather than an assumed 24-hour percentage, and incomplete allowance is labeled estimated. All 147 application tests, 43 Python tooling tests, 16 browser checks, TypeScript and preflight passed. Exact live dashboard asset returned HTTP 200 and cloud smoke checks passed. Production receipt age was 2.95 seconds with 362 samples in the preceding hour. No additional production data mutation, router restart or network changes were made.

### Experimental V2 native reliability — 2026-12-01

Implementation commit 60e68ef: 174 native/host router tests, 247 application,
55 embedded V2 SQL tests, 11 real PostgreSQL 18.6 tests and two mocked V2
browser walkthroughs passed. The native PostgreSQL harness asserts actual
credential-row lock waits, and BusyBox tests terminate processes with
SIGKILL during selected/pending publication, initialization, receipt cleanup,
privacy purge and quarantine. Both transaction orders of a resealed subset
preserved exact WAN totals without duplicate byte accounting. Typecheck,
default and V2 builds, Worker dry-run, preflight and diff checks passed.
See docs/v2-progress.md for results and the reproducible command in
v2/README.md. No V2 live deployment, hosted Data API test or physical
router validation occurred in this pass.

### Experimental V2 data coverage — 2026-12-01

Implementation 1323999: 179 native/host router, 253 application, 56
embedded V2 database, 11 native PostgreSQL 18.6 and two mocked V2
browser tests passed. Targeted suites overlap and are not counted twice.
Actual SIGKILL tests verify rejected-receipt and fenced-discard counter
replay. Strict wire tests cover maximum saturated health payload and
unknown/inconsistent fields; owner and non-owner SQL reads exercise
retained health detail. The host spool benchmark over 20 paired runs
measured 7.001/7.087 ms sealing and 32.487/35.914 ms bulk trim before/after.
This is not physical router performance evidence. Typecheck, both
dashboard builds, Worker dry run, preflight and diff check passed.
No V2 live deployment or router modification.

### V2 independent uplink accounting — 2026-12-01

Implementation ebca0b4: 181 router, 256 application, 58 embedded database,
12 native PostgreSQL 18.6 and two V2 browser tests passed (509 distinct
executions; targeted subsets excluded). Typecheck, both builds, Worker
dry run, preflight and diff checks passed. Fixtures cover disappearing,
failed-discovery, resetting and shared-index uplinks; exact strings and
aggregate consistency; retained boundary and clock-uncertain bytes;
atomic overlap rejection under real lock contention; scoped RLS and
bounded reclamation. Synthetic 120-minute workload used 4668 observations
and 120 uploads for each 0/1/2-role configuration. Serialized bytes
3484629/3543845/3595626; relation allocation 3637248/3686400/3719168
bytes. Short-run host results are not long-term capacity or router
performance guarantees. No live migration or router change occurred.

### V2 clock provenance — 2026-12-01

Implementation 5290fbc: 185 router, 258 application, 59 embedded SQL,
13 native PostgreSQL 18.6 and two mocked browser tests passed, excluding
overlapping targeted suites (517 executions). Typecheck, both builds,
Worker dry run, preflight and diff checks passed. Host fixtures verify
periodic epoch retention, step/staleness/wrong-boot invalidation,
capture timing, marker changes and exact traffic preservation.
Embedded and native PostgreSQL verify clock downgrade and byte
conservation; native tests include lock contention and helper grants.
Two-hour synthetic dual-uplink workload used 4668 observations,
120 requests, 3714146 serialized bytes, 3694592 allocated relation
bytes and no unallocated rows for valid synthetic evidence. No
production migration, physical NTP validation or hosted acceptance.

### V2 unique wall-time coverage — 2026-12-01

Implementation 0149ea5: 185 router, 261 application, 62 embedded SQL,
14 native PostgreSQL 18.6 and two mocked browser tests passed (524
distinct executions). Typecheck, both builds, Worker dry run, preflight
and diff checks passed. Tests cover overlapping reported intervals,
clock epochs and boots, directional scope, cap/bridge behavior,
boundary clipping, fractional endpoint rounding and elapsed denominator.
The native lock race preserves exact byte totals while unioning time.
Static 400-day three-scope benchmark: 115200 rows, empty coverage
21872640 bytes, contiguous 24559616 bytes, maximum 16 fragments
70615040 bytes. Not hosted, router, WAL or steady-state evidence.

### V2 collector quality — 2026-12-01

Implementation dcf22c7: 187 router, 268 application, 62 embedded SQL,
14 native PostgreSQL 18.6 and two mocked browser tests passed (533
distinct executions). Typecheck, both builds, Worker dry run, preflight
and diff checks passed. Native collector tests validate five actual
host projections before and after redaction; source availability,
failure markers, typed privacy constraints, and structured UI tests
exercise missing-versus-zero handling. Ten-minute synthetic dual-uplink
smoke benchmark: 389 observations, 10 requests, 321677 serialized bytes,
1310720 allocated relation bytes. Changed fixture payloads preclude
like-for-like comparisons. No hosted or physical-router acceptance.
