# Ordinary private Preview updates

**Current preparation:** `v2.1.0-alpha.1` is a local-test candidate, not an
installable update. The supported installed-pair update and rollback are not
yet qualified. See [Local-only minor-version rehearsal](#local-only-minor-version-rehearsal)
below. The earlier 2.0-series procedures are scope-specific and do not apply
to the proposed 2.1 update.

Router firmware and monitor APKs are independently versioned. A firmware
sysupgrade may leave monitoring temporarily uninstalled. Prepare the next
private Alpha update before requiring fresh router telemetry. This is not
a first cutover; preserve the existing V2 identity, credentials, queue,
database and retained history.

The Prepare private monitor Preview update workflow runs on the exact
beta-integration/v2 push after the existing 14-job CI succeeds. It checks
the selected source, trust anchor, reviewed schema/catalog and Preview
configuration, then rehearses the web build and isolated no-bundle
Preview dry-run with a synthetic browser key. It never accesses hosted
secrets, publishes Alpha artifacts, signs packages or deploys.
For the earlier 2.0-series preparation, the reference identity is v2.0.0-alpha.2 / 2.0.0_alpha2-r1.
The separate update version gate accepts later V2.0 Alpha updates without
changing official publication or first-cutover policy. The dispatch UI
requires the workflow on the default branch and must select beta-integration/v2
as the ref. Until then the push trigger enables preparation while main remains paused.

Manual preparation from a clean checkout of the exact merged tip:

    COMMIT=$(git rev-parse HEAD)
    CI_RUN=$(gh run list --workflow ci.yml --branch beta-integration/v2 --commit "$COMMIT" --event push --limit 1 --json databaseId,status,conclusion --jq '.[] | select(.status=="completed" and .conclusion=="success") | .databaseId')
    test -n "$CI_RUN" || { echo "Exact integration CI not successful"; exit 1; }
    python3 -B scripts/check-alpha-integration.py --source-commit "$COMMIT" --ci-run "$CI_RUN" --release-tag v2.0.0-alpha.2
    python3 -B scripts/private-preview-prepare.py --source-commit "$COMMIT" --ci-run "$CI_RUN" --release-tag v2.0.0-alpha.2

## Installation and activation remain separate

1. Verify the newly installed firmware's exact package architecture,
   ABI, feed identity, SDK and dependencies. Do not reuse the old
   firmware compatibility qualification. Build both matching APKs using the canonical firmware-native
   supplemental builder via `scripts/build-monitor-apks.sh` with the exact
   firmware SDK **archive directory** and pinned firmware channel/tag,
   signing identity and apk3 tool. Do not run standalone SDK make targets or
   clean cached native dependencies. Write to a new private output directory.
   Obtain separate firmware-trusted signing approval, independently
   verify both signatures and signed static payloads, the exact LuCI
   dependency and the rollback pair. No test-key APK is installable.
2. Preserve V2 configuration, credentials, device ID and queue/state.
   Install both matching APKs with the existing verified trust
   configuration. Bind the original identity if required; never enroll
   a second device for an upgrade. Confirm fresh accepted telemetry
   from the exact expected installed identity.
3. Independently qualify ordinary Preview activation against the actual
   Beta ledger/catalog/ACL, rollback and expected active inventory.
   Use the real Beta browser publishable key and exact web bytes.
   No migration, new Worker, Production routes or cron changes.
4. The official release workflow remains unchanged. The current Preview
   environment only permits Beta tags and the integration branch is
   unprotected. Do not give that branch deployment credentials or
   broaden the existing environment policy. A separately reviewed live
   update entrypoint and approved protected deployment ref/environment
   are prerequisites. Never replay first-cutover activation or bypass
   fresh telemetry because the monitor is not yet installed.

Preparation is independent of the live activation gate. It does not
certify firmware compatibility or hosted readiness.


## Current firmware replacement: retained V2 installation

After the reviewed integration tip has passed CI and the owner authorizes
firmware-trusted signing, run the installer from that exact clean checkout.
It defaults to preflight, validates source, pinned APK tool, package
signatures, checksums, matching native/LuCI identity and exact installed
firmware/feed. It stages only the two APKs under /tmp and uses the installed
base to simulate the dependency plan without network or repositories. It checks free filesystem space on /tmp and /overlay and validates exact reviewed OpenWrt lifecycle hooks; unknown hooks or triggers are rejected.

    python3 -B scripts/install-private-preview-apks.py root@ROUTER_IP --packages /path/to/verified-pair --apk-bin /path/to/verified-apk.static --release-tag v2.0.0-alpha.2 --ci-run "$CI_RUN"

Only append --apply after reviewing that plan. The installer is restricted
to the post-sysupgrade case where both packages are absent and an existing
V2 Beta configuration remains. Preserve the previous trusted signed package pair separately before --apply. The installer saves a private WSL retained-state archive and installed-package inventory (not a complete rollback image),
leaves the monitor disabled, preserves the original device, credentials and
other monitor settings, and refuses unrelated package transactions. It does
not flash firmware, modify AdGuard Home or CAKE autorate, change endpoints,
enroll a second device, or automatically apply a recovery operation. If
dependencies are missing, resolve them using the exact firmware feed
separately and repeat preflight.

Use LuCI to verify the original binding, enable monitoring and observe
accepted telemetry before the ordinary Preview activation. AdGuard Home
aggregate export is explicit opt-in; enter its exact local IPv4 and HTTP
port, with the existing root-only adguard.netrc authentication file if
required. Do not disable AdGuard authentication or move its listener.
Only enable the new CAKE autorate and additional AdGuard detail export toggles after the matching Worker
is deployed; old Workers reject unknown service fields. Afterward these toggles can stay enabled even if the underlying logs are disabled. Future controller SUMMARY/SHAPER logging or AdGuard query logging will automatically provide bounded numeric detail without a package upgrade. The monitor never enables underlying logging itself. No new stream,
endpoint, SQL schema or polling schedule is required.


## Local-only minor-version rehearsal

The proposed next private update is `v2.1.0-alpha.1` (APK
`2.1.0_alpha1-r1`), retaining the existing Beta Preview destination.
This version is a test-candidate identity, not a change to publication or
live update eligibility. Alpha 1 of a new minor version is not the first
V2 cutover. The existing 2.0 same-series and private-update guards remain
in force. A reviewed, proven compatible installed-pair transaction and
rollback procedure, current device/firmware/SDK/dependency evidence, exact
integration CI and separate live authorization are required before any
2.0-to-2.1 installation or activation. Do not reuse the absent-pair installer
on an installed pair.

From the exact clean reviewed candidate checkout, use a new private
output directory outside the source tree. Build both APKs with a new local
test key using the documented package-only build; retain their original
checksums, exact source identity and fingerprint. To build and assemble
the matching synthetic-only web artifact, set COMMIT to the exact checked-out
commit, WEB to an existing separate private directory, OUTPUT to the
original package-only output, CANDIDATE to a new separate directory,
APK to the verified pinned portable apk executable and TEST_PUBLIC_KEY
to the matching disposable public key. Run:

    python3 -B scripts/monitor-bundle.py build-local-private-update "$WEB/monitor-private-update-candidate.tar.gz" --source-commit "$COMMIT" --release-tag v2.1.0-alpha.1
    python3 -B scripts/verify-beta-candidate.py "$CANDIDATE" --private-update --assemble-from "$OUTPUT" --candidate-bundle "$WEB/monitor-private-update-candidate.tar.gz" --source-commit "$COMMIT" --release-tag v2.1.0-alpha.1 --apk-bin "$APK" --test-monitor-key "$TEST_PUBLIC_KEY"

The builder uses a fixed synthetic browser key and isolated Preview
dry-run; it does not need or consume a real provider credential. The
archive has a distinct candidate-only name and provenance marker. The
verifier requires the pinned APK tool, a fingerprint distinct from the
firmware-trusted key, exact original APK hashes, exact source/schema and
matching APK versions/architectures/dependency/payload. It never signs,
publishes or installs. Existing release extraction rejects these candidate
bytes. Inspection is artifact identity only, not upgrade compatibility
or deployment readiness. Preserve the earlier private-update commands
above for their original supported 2.0 scope; do not use them to bypass
the minor-series gates. Never relabel earlier artifacts with a new source
or version.
