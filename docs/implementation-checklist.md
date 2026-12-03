# Native V2 implementation and acceptance checklist

Status describes the exact release candidate, not earlier development passes.
The prior V1 acceptance record and transitional V2 checkpoints remain in Git
history and [verification](verification.md); they do not qualify this release.
Target: `v2.0.0-beta.1` / `2.0.0_beta1-r1`. Only the initial Beta publication tag is eligible; exact source, CI, trust
and independent artifact acceptance remain mandatory. Live activation is fenced.

## Required before initial Beta qualification

- [ ] Native agent only: remove old active runtime, settings conversion,
  protocol flags and obsolete package dependencies. Verify retained native
  collector, procd, UCI and RPC/ACL parity with the LuCI component.
- [ ] Pure V2 Worker and dashboard: remove V1 API, maintenance, feature switches,
  UI and active dependencies. Verify current protocol, owner isolation, consent,
  scoped metrics, control plane, fresh settings and accessible archive view.
- [ ] Selected seven SQL files in manifest order: exact source/schema identity,
  bounded accounting, PostgreSQL 17 local transaction/concurrency tests,
  access/privilege and retention invariants, no accidental historical SQL install.
- [ ] Same-device local-only migration rehearsal: original UUID/owner,
  all available privacy-permitted telemetry and exact totals; format-2
  imported history with original precision/provenance, no duplicated device,
  old credential, settings or preferences. Verify counts, idempotence,
  rejection, rollback and unresolved storage/object reconciliation.
- [ ] Component drafts reviewed and integrated within the file cap, no
  lost fixes or immutable historical objects; canonical unit, historical,
  browser, native, database, preflight, typecheck and build checks pass on
  the exact coherent candidate. A green component PR is not final acceptance.
- [ ] Firmware-matched native AArch64/noarch APK pair with exact version,
  package inventory/dependencies, ELF/ABI, target loader checks, signature
  verification with an isolated local test key, offline install and rollback.
- [ ] Exact same-source candidate-only web bundle and selected schema identity,
  isolated Preview config dry-run, strict checksum manifest and candidate
  verifier. Test-key artifacts are not firmware-trusted official assets.
- [ ] Independent acceptance and explicit owner approval of promotion,
  official signing and publication, with protected main push CI and
  immutable source/tag/channel/asset verification. Publication alone does
  not authorize deployment.

## Separate authorized cutover

- [ ] Preserve coherent recovery backups and original signed recovery pair;
  establish cutover boundary, reconcile legacy storage deletion and notification obligations,
  stop old producers/maintenance, apply selected schema and import telemetry.
- [ ] Verify same-device/owner binding; rotate a fresh V2 credential and
  reject the previous credential. Owner manually installs the approved
  package pair with fresh disabled settings, then authorizes activation.
- [ ] Verify initial active producer and accepted telemetry on the same
  logical device, explicit counter/boot baseline and cutover gap.
  No automatic mixed-version fallback or reverse settings migration.

## Deferred until after initial Beta installation

- [ ] Actual router failure/recovery, controlled network/Wi-Fi forwarding,
  process-tree CPU/RAM/buffer and TLS costs.
- [ ] Hosted schema/owner/credential/readiness, notification delivery and
  provider allocation/usage measurements.
- [ ] 72-hour soak and sustained correctness, storage churn, resource
  utilization and retention validation before Stable.

These deferred checks have not passed. Do not consume hosted test resources
during preparation or claim physical or deployment readiness from local
fixtures. See [release policy](releases.md), [limitations](limitations.md),
and historical [test evidence](verification.md).
