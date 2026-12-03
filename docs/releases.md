# Monitor releases

## Release identity and current status

The next coordinated major release is `v2.0.0-beta.1`, mapping to APK version
`2.0.0_beta1-r1`. It consists of a native AArch64 `nicx-telemetry` APK,
a noarch `luci-app-nicx-telemetry` APK, a Worker/dashboard bundle and the
selected protocol/schema 2 identity, all built from the same exact commit.
Internal workspace package versions are not public release identifiers.
Without an explicit release version the two OpenWrt package recipes use
`2.0.0_alpha0-r1`, which is distinct from and sorts below the official Beta.
Development-default APKs are not eligible for official publication.

The official publication path permits only `v2.0.0-beta.1` until a new
release policy is independently qualified. The tag gate alone is not release
approval: exact protected-main push CI, source qualification, independently
trusted APK verification, web/schema identity and actual artifact acceptance
remain mandatory. Stable, other prereleases and live activation stay fenced.
Do not use protocol-1 helpers or label native packages with an earlier major.
Source-only tests are not evidence that live readiness has passed.

Stable uses immutable GitHub releases tagged `vMAJOR.MINOR.PATCH`; Beta uses
immutable prereleases tagged `vMAJOR.MINOR.PATCH-beta.N`. Never reuse a tag or
replace published assets. Compatible PATCH updates within the V2 MAJOR.MINOR
series must preserve mutual package/web/protocol/schema compatibility.
The first V2 release is incompatible with V1 and switches all active components
together. Historical releases and backups remain emergency recovery evidence,
not a supported mixed-version runtime.

## Qualification and publication

1. Integrate independently reviewable component PRs into the approved
   integration branch, then promote the coherent tree to protected main only
   after maintainer approval. Require exact main-branch push CI before an
   official release; intermediate green PR checks are not final qualification.
2. Verify the exact clean source, selected seven SQL files in manifest order,
   native runtime/RPC/ACL and dashboard/Worker V2-only behavior. Run local
   regression, browser, PostgreSQL 17, firmware dependency/ABI and signature
   checks, and a local same-device migration/rollback rehearsal.
3. Build the two APKs with the matching firmware-compatible SDK and a local
   test key, not the firmware trusted key. Verify actual package contents,
   architecture, version, dependencies, fresh disabled configuration and
   target loader execution. Retain the original signed recovery artifacts.
4. Build and inspect the exact matching candidate-only web bundle, schema
   identity, source commit, package hashes and signing fingerprint. Local
   candidate inspection is identity verification, not proof of firmware trust
   or hosted readiness. Candidate-only bundles must not enter the official
   release unpack/deployment path.
5. After independent acceptance and explicit authorization, build/sign the
   official assets using the verified firmware trust chain and approved
   release tooling; verify the immutable draft before publication.

Before building either package or web artifacts, check out the reviewed,
exact integrated source and ensure the working tree is clean. Set `COMMIT`
to its full commit SHA (for example, `COMMIT=$(git rev-parse HEAD)` after
checking that HEAD is the intended reviewed commit). Use that same value
for the web build and candidate assembly; do not switch source between them.

Set `SDK` to the prepared firmware-matched SDK directory, `OUTPUT` to a new
private output directory outside the checkout and SDK, and
`TEST_PRIVATE_KEY` / `TEST_PUBLIC_KEY` to the matching local test-key paths.
For a prepared dedicated SDK and a clean checkout, the package-only command
`scripts/build-monitor-apks.sh "$SDK" v2.0.0-beta.1 "$OUTPUT" "$TEST_PRIVATE_KEY" "$TEST_PUBLIC_KEY"` builds the
two versioned recipes, with output outside the checkout. It does not publish
or install packages. A test-key build proves only local signature verification.
Do not provide a trusted private key until signing is authorized. Confirm
the trusted public PEM against the firmware manifest, then compute the
monitor DER fingerprint with
`openssl pkey -pubin -in public-key.pem -outform DER | sha256sum`.
The PEM and DER hashes are not interchangeable.

For the local-only web rehearsal, choose a separate, new private `$WEB`
directory outside the checkout and SDK. Keep `$OUTPUT` reserved for the
original package-only build and choose a third, not-yet-existing
`$CANDIDATE` directory for assembly. Export `VITE_SUPABASE_ANON_KEY` with
only the target Beta project's browser publishable key (`sb_publishable_…`);
never supply a backend secret or legacy role JWT. For a local synthetic
rehearsal, an explicitly synthetic publishable-format value is sufficient;
the resulting artifact is not for publication. From the exact clean source, run:

```sh
mkdir -m 700 "$WEB"
python3 scripts/monitor-bundle.py build-local-beta "$WEB/monitor-candidate.tar.gz" \
  --source-commit "$COMMIT" --release-tag v2.0.0-beta.1
```
This invokes the local build and Wrangler dry-run only, validates the
pure V2 Preview configuration and produces explicitly candidate-only bytes.
The ordinary release extractor rejects this archive. Do not upload or activate
it. Test builds using a synthetic publishable key are not production artifacts.

Assemble the original package-only build output and the separately built web
archive into a **new private directory** without rewriting their original
inputs. The verifier checks the original APK checksums, immutable selected
schema, exact tag and source, candidate bundle and test-key signatures, then
checks the complete assembled manifest and package payload. Set `APK` to
the absolute path of the verified pinned apk-tools 3 static executable
outside the checkout. If it has not yet been prepared, choose a new path
in an existing private directory and run
`python3 -B scripts/release_trust.py "$APK"` to retrieve and verify it
(or use the script's `--archive` option with the previously verified archive).
Then run:

```sh
python3 scripts/verify-beta-candidate.py "$CANDIDATE" \
  --assemble-from "$OUTPUT" --candidate-bundle "$WEB/monitor-candidate.tar.gz" \
  --source-commit "$COMMIT" --release-tag v2.0.0-beta.1 \
  --apk-bin "$APK" --test-monitor-key "$TEST_PUBLIC_KEY"
```

Use an explicit test-key pair for the package-only build. Do not copy a private
key into either artifact directory. Assembly never signs or publishes; it
refuses an existing destination and leaves no candidate on failed inspection.

The publication workflow is verification-only for both channels. It must
verify protected-main ancestry, exact main CI, immutable release assets,
source/tag/channel and schema/bundle identities without hosted credentials.
Official release preparation (not the local test-key candidate rehearsal above) and the publication verifier use the independently
established public firmware trust anchor in `scripts/trust/firmware.pub`
and the pinned apk-tools 3 static executable. The public PEM and DER digests
are independently pinned; candidate manifests cannot choose the key.
The runner downloads the exact Alpine 3.23 x86_64 apk-tools-static 3.0.11-r0
archive, checks the archive and extracted executable SHA256 before execution,
and verifies the two package signatures, metadata and static payload against
the exact source. This is not a substitute for the independently accepted
clean build/ABI/dependency evidence for the compiled binaries. The tool was
qualified against both existing firmware-signed indexes and prior local
signed packages; the Alpine distribution signing key was cross-checked with
Ubuntu's authenticated distribution-gpg-keys package. Any trust/tool update
requires new independent qualification.
Publication does not authorize activation. Activation is a separately
approved dispatch at the exact published tag, with explicit confirmation and
channel-specific protected environment approval. Revalidate release identity,
assets, current-release eligibility and target readiness before deployment.
Never dispatch an intermediate commit or a local candidate bundle.

## Environments

| Channel | GitHub environment | Cloudflare target | Origin |
| --- | --- | --- | --- |
| Beta | preview | nicx-router-monitor, named Preview beta | https://beta.router.nicx.me |
| Stable | production | nicx-router-monitor | https://router.nicx.me |

The named Preview has separate Supabase bindings, backend credentials and
rate-limit namespace. The allowed fallback origin is
https://beta-nicx-router-monitor.nicx.workers.dev. No production routes,
production secrets, inherited resource bindings or scheduled triggers belong
in the temporary Preview configuration. Preview must not send notifications.
Actual routing and provider configuration require separate verification;
source configuration validation is not live proof.

Configure protected environments with tag-only channel rules and approval.
The deployment path uses matching environment-scoped `CLOUDFLARE_API_TOKEN`,
`SUPABASE_SECRET_KEY`, `SUPABASE_DB_URL`, `SUPABASE_DB_CA` and
`SIGNING_KEY_SHA256`. The browser receives only its target project's
publishable key. Never commit credentials or include them in logs, artifacts
or PRs. Database readiness uses TLS with hostname verification and a read-only
transaction; do not relax schema/ledger/ACL/owner/credential checks to make
an empty or mismatched environment pass.
The runtime inventory's `source_commit` and `build_id` describe the installed
firmware's immutable build marker (`/rom/etc/jidu6111-build`), not the monitor
repository. The expected device map must use that verified firmware identity
and exact installed monitor APK version; the separate artifact
`SOURCE_COMMIT` identifies the monitor release source.

## First V2 cutover: one device, fresh credentials

This is an operator-approved coordinated change, not an automatic upgrade.
No actual database operations, credential rotations, deployment or router
installation occur during preparation.

- Before cutover, preserve verified offline database and configuration
  backups, original signed packages and the exact prior application version.
  Record the original device UUID/owner association and final trusted source
  observation boundary. Quiesce the old producer and ingestion only in the
  approved cutover window.
- Prepare the selected V2 schema. Run the private local-only telemetry import
  utility against explicitly authorized source/target identities. It is never
  tracked, bundled or run by CI. Preserve all available privacy-permitted
  retained telemetry: samples, counters, usage ledgers, rollups, logs,
  boot/observation provenance, latest state and diagnostics. Preserve original
  timestamps, precision, owner association and exact known totals. Retain
  historical billing boundaries as provenance rather than importing settings.
  Verify actual per-section fingerprints, serialized row/page/manifest caps,
  external object references, target capacity and provider headroom before
  staging. Refuse an incomplete or oversized import; never truncate it.
  Derived historical alert events and ingestion receipts are explicitly
  excluded from the active import, but preserved in the full private backup
  for emergency recovery.
- Validate coverage, counts, checksums, exact traffic totals, idempotence,
  owner isolation and the absence of duplicate devices. Where historical
  records cannot be represented as new observations, keep bounded read-only
  imported history with exact provenance; do not sum overlapping ledgers,
  interpolate missing data or invent precision.
- Stage exactly one logical device with its original UUID, owner and
  display name, the verified immutable archive, a revoked initial V2
  credential and no prior V2 producer/control state. Check the staged-revoked
  first-cutover witness against the independently verified archive identity.
  Do not copy V1 credentials, salts, router settings, preferences, alert
  rules, client names/config or control state. Under separate authorization,
  issue a fresh V2 credential for that original device, never create a second
  device. Verify old credential denial and the bound-before-registration
  witness before enabling the agent. Neither witness proves actual accepted
  telemetry.
- Stop/disable the old service before installing the approved package pair.
  Do not assume package conffile semantics automatically reset configuration.
  Credential files under `/etc/nicx-telemetry/` may survive uninstall or
  sysupgrade. After old credential revocation and preservation of the required
  private rollback backup, remove only retained old credential files locally
  before fresh V2 binding; follow the [fresh setup guide](router-fresh-setup.md).
  The owner installs manually and explicitly establishes fresh disabled V2
  settings, endpoint, original device identity and new credential, then enables
  after approved binding/readiness. No automatic V1 settings conversion or
  fallback. Retire old app/ingest and obsolete maintenance in the same approved
  transition; no simultaneous active V1/V2 operation.
- Before activation, freeze legacy producers and reconcile all outstanding
  legacy storage deletion and notification queues, object references and
  obligations through the authorized cutover procedure. Verify the queues
  have no unresolved pending or in-flight obligations. For the deployed V1
  lineage, the offline frozen-source gate refuses undelivered notifications
  with fewer than eight attempts or any active lease at the frozen timestamp.
  Record owner-approved dispositions before proceeding, regardless of device
  revocation or later retry eligibility. Preserve terminal notification history
  and queue counts/fingerprints in the full private rollback backup; do not
  replay obsolete notifications into V2. Retire legacy notification writers and
  senders as well as ingestion and maintenance, and preserve evidence that
  pending obligations were fulfilled or explicitly resolved. Do not discard
  unresolved records or re-enable a legacy consumer. Verify that no V1 producer,
  ingestion endpoint or maintenance trigger remains active. Unresolved
  obligations block activation.
- Verify a new V2 boot/counter baseline, explicit cutover gap and actual
  accepted telemetry for the original device under the approved activation
  procedure. Keep imported history distinct from new observations. Record
  readiness evidence and preserve backup until validated retirement.

Ordinary V2 updates require strict expected-device, current-producer and
accepted-telemetry readiness plus exact schema, access and target identity.
The first cutover requires its own reviewed pre-activation prerequisites
and post-binding witness; it must not be a generic readiness bypass.
The exact Preview/production activation order is a separate owner decision.

The developer-only DEV-39 launcher remains fenced: selected schema, seed
and health-response mock contracts are not a full startup qualification.
This is distinct from production release acceptance. The first Beta publication path is independently gated by the exact source,
CI, approved trust and artifact evidence; the protected live activation
entrypoint remains fenced until its actual environment and cutover checks are
qualified. Do not use developer fixtures or test-key candidates as a substitute.

Emergency recovery, if needed, is separately approved restoration of the
original coherent application/database/package/configuration snapshot, not
a supported V2-to-V1 settings translator or reverse migration. Do not delete
historical data or restore revoked credentials without an explicit recovery
plan and verified authorization.

## Deferred acceptance

Physical router testing, hosted provider measurements and the 72-hour soak
are deferred until after the first Beta installation. They are not passed
and remain required before Stable promotion. Local validation and exact
artifact qualification remain mandatory before that initial installation.
Do not generate hosted synthetic traffic or consume free-tier test resources.
