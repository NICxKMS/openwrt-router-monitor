# Implementation and acceptance checklist

Statuses describe evidence, not intent. A checked implementation item does not imply cloud or hardware acceptance.

- [x] Phase 1: inspect workspace, review official cloud limits and local firmware source, record architecture.
- [x] Phase 2: workspace, shared schema and semantic utilities, schema tests.
- [x] Phase 3: migrations, enrollment/credential RPCs, RLS, historical queries, PostgreSQL tests.
- [x] Phase 4: Worker ingestion, management, validation, rate limits, errors, tests.
- [x] Phase 5: installable shell agent, bounded queue, TLS, procd, fixture tests.
- [x] Phase 6: local and actual-router ingestion through Worker/PostgreSQL/dashboard confirmed.
- [ ] Phase 7: modular capability-aware collectors and diagnostics.
- [x] Phase 8: authenticated responsive dashboard, all requested sections, historical queries, exports, Realtime/polling.
- [ ] Phase 9: log pipeline, rollups/retention, cloud alert evaluation and notifications.
- [x] Phase 10: OpenWrt Makefiles, LuCI controls, rpcd ACLs, build verification.
- [ ] Phase 11: security review, automated checks, host measurements, actual-router benchmark harness.
- [x] Phase 12: deployment automation, CI, reproducible documentation.

## Acceptance requiring external access
- [x] Supabase Free Mumbai project provisioned; migrations, RLS, private bucket, latest publication and scheduled maintenance verified. Owner Auth/live Realtime delivery are separate checks.
- [x] Modern backend secret configured; Worker/assets deployed to router.nicx.me; HTTPS/CSP and real database credential rejection verified.
- [x] Actual JIDU6111 package install and enrollment confirmed by user; real samples independently verified in PostgreSQL.
- [x] Actual LuCI enrollment, Save & Apply and Test connection confirmed by user; memory/packages snapshots verified separately; the Beta 4 credential replacement and local Test connection succeeded and new samples were independently observed.
- [ ] Outage/reboot/retry/alert tests with actual services.
- [ ] Actual RAM, CPU, upload data, routing and Wi-Fi impact measured.
- [ ] Free-tier usage observed over representative workload, retention adjusted to measured row sizes.

## Current evidence
- 142 application/shared/Worker/dashboard tests pass, including review regression cases.
- 42 PostgreSQL integration tests plus one schema test; exported host-agent sample enabled, no skips.
- 75 router/host checks pass with native BusyBox and independently built jshn; Beta 4 APK signatures verified and packages installed on the real router.
- 16 desktop/mobile browser checks pass with clearly labeled test-only fixtures.
- Phase 6 now has actual physical-router→Worker→PostgreSQL→dashboard acceptance, plus the local tests.
- Phase 7 has real package dependencies, memory and interface detail; optional hardware counters remain unavailable; see limitations.md for optional collectors. Phase 9 has logs/retention/cloud alerts; recipient delivery is deferred. Phase 11 now has an initial actual-router CPU/RSS/buffer observation; controlled routing/Wi-Fi and peak/HTTPS attribution remain pending.
- User confirmed router192.168.50.1, JIDU6111, SNAPSHOT r0+38470-c3af7ee2f2, kernel6.18.60, APK and171524 KiB free overlay. SSH password works in user terminal; agent SSH key is not authorized.
- Owner Auth user exists, public signup is disabled and one actual router is enrolled. No production fixture telemetry inserted.

User confirmed both nicx-telemetry and luci-app-nicx-telemetry installed successfully after the coreutils-stat feed fix. Enrollment/live telemetry independently verified afterward.

Cloud first real acceptance: owner signed in, one device enrolled, enrollment code consumed,4 actual samples received at2026-11-25T10:01:29Z. User confirmed dashboard observations and successful LuCI Test connection. No fixture records were inserted into this project.

Live checks also confirmed synchronized clock, successfuluploadcounter, zero droppeditems, credentialdirectory700/token+salt600, actual memory/packages snapshots stored and a clearly labeled local acceptance log received. Immediate/in-flight/completed feedback is deployed in LuCI and the dashboard. A real release2 memory snapshot UUID was confirmed stored and the local state advanced to uploaded. Telegram setup is deferred by the owner.

## November 29 cutover

Production schema and separate offline data migration completed after verified local backup and rollback rehearsal. The matching Worker and dashboard are deployed. Physical-router package signatures, installation, live uploads and timezone detection are verified. See verification.md and deployment-state.json for exact evidence and remaining acceptance gates. Full process-tree performance, sustained provider usage, isolated Beta hosting and controlled outage tests are not yet verified.

## Experimental V2 reliability gates (not deployment acceptance)

- [x] Native PostgreSQL fixture verifies actual credential-lock races for
  registration, upload/recovery, credential rotation, maintenance, and
  rebatching a non-private subset without duplicate WAN accounting.
- [x] Native host fault injection interrupts selected/pending publication,
  producer identity initialization, acknowledgment removal, privacy purge
  and singleton isolation; same-boot recovery is verified.
- [ ] Whole main-loop, real PostgREST and physical router failure injection;
  per-stream loss/coverage, clock provenance and per-uplink accounting.
- [ ] Sustained native storage, WAL/vacuum and actual-router performance
  measurements, provider advisors, migration and authorized Beta soak.

### V2 coverage checkpoint

- [x] Per-stream bounded RAM loss categories, replay-idempotent rejected
  receipts and fenced discards, strict health wire validation, isolated
  historical/live readback and specialized dashboard display.
- [x] Reported attributed WAN interval duration/count visible without
  claiming completeness or inventing missing observations.
- [ ] Unique wall-clock coverage, per-uplink accounting, comprehensive
  unavailable/partial/reader and crash-exact ordinary loss tracking,
  real hardware measurements.

### V2 independent uplink checkpoint

- [x] Fixed WAN/USB role deltas survive partial aggregate observations.
- [x] Scoped atomic overlap admission, exact receipts, boundary and
  unallocated accounting, owner queries, bounded retention and UI scope.
- [x] Native lock-race and synthetic scoped-ingestion regression tests.
- [ ] Stronger clock/boot provenance, unique coverage, arbitrary uplink
  discovery if required, long-term scoped ledger/WAL/vacuum measurements
  and physical-router validation.

### V2 clock checkpoint

- [x] Boot-bound expiring NTP evidence and clock epoch continuity.
- [x] Typed traffic clock projection, database consistency checks and
  exact-byte preservation on clock downgrade.
- [x] Retained unallocated interval durations exposed separately.
- [ ] Unique wall-clock coverage and gap bounds, physical-router NTP
  cadence/ordering/clock discontinuity validation, external attestation
  limitations and hosted acceptance.

### V2 wall-coverage checkpoint

- [x] Bounded directional wall-time union per scope, overlap handling
  across boots, bucket-boundary clipping, explicit storage limitations.
- [x] Elapsed-period denominator and unconfirmed-time reporting with
  owner-only reads and byte totals unchanged.
- [x] Static native 400-day billing bucket allocation and read benchmark.
- [ ] Sustained churn, WAL/vacuum, physical device and hosted validation;
  distinguish specific causes of unconfirmed measurement gaps.

### V2 collector quality checkpoint

- [x] Bounded typed Wi-Fi, connectivity, process CPU, conntrack and
  filesystem ingress projections and native payload contract tests.
- [x] Recognized sensitive dynamic-key removal and typed timestamp
  preservation; explicit failed slow-attempt observations.
- [x] Structured live/history details for the five typed collectors.
- [ ] Remaining rich collector contracts, comprehensive privacy audit,
  actual-device source quality, whole-runtime failure and accessibility
  validation, sustained storage and deployment acceptance.

### V2 remaining-work register and richer collectors

- [x] Canonical [remaining objectives](v2-remaining-objectives.md) with persistent IDs and AGENTS.md update rule.
- [x] Typed SQM, CAKE, routing, services and process-memory projections and structured views, local tests.
- [x] Targeted keyboard-scroll and axe checks; explicit oversized SQM/CAKE fallback.
- [ ] Remaining rich/core/structural/diagnostic contracts, populated physical-device validation, full accessibility and byte-budget audit. See objective IDs V2-08 through V2-12 and V2-27.

### V2 pressure/hardware and billing WAL checkpoint

- [x] All twelve rich periodic collector families have dedicated typed contracts and structured live/history detail views.
- [x] Slow periodic envelope-budget fallback with original source time and explicit reason; local test.
- [x] Native billing-only WAL/vacuum benchmark and exact byte/interval assertions.
- [ ] Core/event/diagnostic privacy, failure-marker atomicity, full budget audit, mixed-ingest churn, hardware and hosted validation. See V2 remaining objectives.

### V2 typed core/structural, failure journal and notification outbox

- [x] Typed detail for all periodic streams and six structural kinds; local contracts and core round-trip tests.
- [x] Journal-first slow failure loss accounting, replay and duplicate-marker regression tests.
- [x] Opt-in local incident notification outbox, ownership and lease/retry/cleanup tests.
- [ ] Diagnostic snapshot privacy, full runtime loss accounting, provider integration and delivery ambiguity, full mixed native storage/WAL, device and hosted acceptance. See V2 objective tracker.
