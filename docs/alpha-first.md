# Private Alpha 1 preparation and owner installation

Alpha 1 is `v2.0.0-alpha.1` / `2.0.0_alpha1-r1`. The sole router will use
the existing named Beta Preview (`https://beta.router.nicx.me`) and isolated
Beta database; Production continues to use its existing V1 application until
an independently authorized later transition. Keep main paused. No public
Alpha release, second Worker, extra router migration infrastructure, mixed
runtime, or ongoing migration service is required.

## Exact source and local rehearsal

Use a clean checkout of the reviewed integration tip. The read-only gate
checks GitHub's exact current `beta-integration/v2` ref, successful push CI
for that SHA and every required execution job, the selected schema/catalog
and committed trust and isolation configuration. It is not signing or live
activation approval. Before qualifying the actual Alpha, run:

```sh
COMMIT=$(git rev-parse HEAD)
python3 -B scripts/check-alpha-integration.py --source-commit "$COMMIT" --ci-run "$CI_RUN"
```

A correction PR may rehearse locally before its authorized merge, but its
PR result does not replace the final merged-tip check. Never reuse a
different source SHA, label the failed baseline as qualified, or distribute
an intermediate build. Retain the gate output with artifact evidence.

Prepare the matching firmware SDK and independently pinned APK verifier as
in [releases](releases.md); only build the native and LuCI recipes. Use new
private output paths outside the checkout and SDK and a separate local
test-key pair. For the offline rehearsal only:

```sh
# All source builds reuse the exact firmware supplementary SDK archive;
# no direct SDK make targets or host-header substitutions are supported.
export JIDU6111_FIRMWARE_REPO=/path/to/openwrt-jidu6111
export JIDU6111_FIRMWARE_CHANNEL=stable JIDU6111_FIRMWARE_TAG=v1.1.0
export JIDU6111_PINNED_APK3="$APK" JIDU6111_MONITOR_JOBS=4
export JIDU6111_MONITOR_QUALIFY=1 # test key; output is NOT installable
sh scripts/build-monitor-apks.sh "$PINNED_FIRMWARE_SDK" v2.0.0-alpha.1 "$OUTPUT" "$TEST_PRIVATE_KEY" "$TEST_PUBLIC_KEY"
unset JIDU6111_MONITOR_QUALIFY
mkdir -m 700 "$WEB"
VITE_SUPABASE_ANON_KEY=sb_publishable_fixture_only python3 -B scripts/monitor-bundle.py \
  build-local-alpha "$WEB/monitor-candidate.tar.gz" --source-commit "$COMMIT" --release-tag v2.0.0-alpha.1
python3 -B scripts/verify-beta-candidate.py "$CANDIDATE" \
  --assemble-from "$OUTPUT" --candidate-bundle "$WEB/monitor-candidate.tar.gz" \
  --source-commit "$COMMIT" --release-tag v2.0.0-alpha.1 \
  --apk-bin "$APK" --test-monitor-key "$TEST_PUBLIC_KEY"
```

The verifier supports initial Alpha as an explicitly different local
candidate identity in the same Beta environment. Check SHA256, exact native
AArch64 and LuCI noarch metadata, exact LuCI dependency, packaged channel
marker/static contents, ELF/ABI and offline solver against the actual
firmware feeds. Include only dependencies genuinely missing from the
owner's verified installed inventory; no firmware rebuild. Retain the
original signed V1 recovery pair and matching dependencies. The synthetic
browser key and test-key APKs are **never installable or deployable** as
the approved release. The ordinary release unpacker rejects the candidate
archive. The official Beta/Stable release and activation gates are not
relaxed by these commands.

## Separately authorized Alpha cutover and activation

This section describes prerequisites and ordering, not live commands or
permission. The current official activation entrypoint fails closed. Before
any actual Preview activation, independently qualify an explicit
Alpha-only, local activation path with the same checks and the actual
target witnesses below. Do not dispatch the official tag workflow for
Alpha, relabel a rehearsal archive, or manually bypass the activation
fence. No Production deployment or new Worker. No candidate-only bytes or
synthetic browser key enter live activation.

1. Review the exact merged source, successful push CI, artifact manifest,
   firmware compatibility, rollback set and independent acceptance.
   Obtain separate explicit signing approval and produce the exact pair
   with the pinned firmware trust infrastructure. Verify it independently
   against the firmware public anchor and check the signed dependency and
   static payload identity again. Build the matching Alpha web bytes with
   the actual Beta browser publishable key via the separately qualified
   local preparation/activation path; verify the new manifest. No public
   release required. Do not treat test-key signatures as firmware trust.
2. Under separately approved private local migration, verify the exact
   V1 source and Beta target project identities, inventory/backup/restore
   evidence, source freeze, queue reconciliation, retained objects,
   target capacity and imported history/UUID/owner/precision. No old
   credentials, incompatible runtime tables or settings become active V2
   data. Preserve the original V1 backup and production application;
   do not delete data as part of preparation. Stop all legacy monitoring
   writers before enabling the sole new writer.
3. Qualify the actual Beta catalog/ledger/ACL and staged-revoked
   first-cutover witness against the verified import identity. The
   selected seven schema files and catalog reference are necessary but
   not proof of hosted application. Keep the V2 Beta database and schema
   isolated from Production. Establish the pre-use inventory and UTC
   baseline before first ingestion.
4. Under separate provider authorization verify the existing named
   Preview's account, custom domain, isolated Beta project, distinct
   rate limiter and target-specific secrets, including owner access.
   Generate its exact bundle config using `preview-config.py`; retain
   independent dry-run/byte identity evidence. Preview notifications
   remain off and no Production routes or Cron are present. Use only
   the existing named Preview. Qualify and verify the Beta-only DB-native
   maintenance job and retention plan emitted by
   `python3 -B scripts/preview-config.py --maintenance-plan`; check actual
   scheduler role, job, schedule, execution and cleanup policy, not just
   the plan output. Do not change Production maintenance.
5. Only after independent acceptance of actual prerequisites and separate
   Preview deployment authorization may the approved Alpha-specific
   activation procedure target the named Preview. Verify the deployed
   origin and credential-free identity, exact deployed artifact identity,
   schema/readiness and owner access. A matching environment marker is
   not evidence of migration or credential readiness. Do not issue or
   bind a credential to a wrong or unverified destination.
6. Under separate credential authorization issue a fresh V2 Beta credential
   for the original migrated UUID and owner. Verify staged and
   bound-before-registration witnesses and legacy credential disposition.
   Record the actual first accepted receipt/boot/producer after enabling,
   along with the cutover gap and original identity. Only one writer.

## Owner-only manual router installation

Wait until the exact firmware-trusted pair, required dependencies, actual
backup/import/schema, Preview, maintenance and destination readiness have
been verified. The owner alone installs. Verify file hashes and APK
signatures using the approved firmware trust; do not use untrusted flags,
force install, flash firmware or alter unrelated networking. Record the
installed firmware release and installed dependency inventory, check
available space and keep the original verified signed recovery packages.
Stop/disable only the monitoring service and preserve its private config,
credential and queue/state backup. Reconcile the source queue in the
approved cutover, not by deleting it.

Install the two exact Alpha APKs together with only verified required
missing dependency APKs, using the router's existing trusted APK package
manager and the approved feed. The actual installation command must be
generated from the verified final inventory and artifacts. Do not assume
conffiles are reset. Follow [fresh setup](router-fresh-setup.md) to stage
the complete stock V2 UCI file from the verified native APK and replace
only the monitoring configuration while stopped. Keep protocol 2,
disabled telemetry, empty endpoint/device ID, log and diagnostic exports
off. Never reuse old credentials or copy the legacy UCI sections.

Sign in to the verified Beta Preview as the original owner. The dashboard
must indicate Beta / alpha. In LuCI verify package channel alpha, selected
environment Beta and the canonical readonly origin. Bind existing V2
device with the original UUID and the freshly issued correct destination
credential, not a second enrollment. Confirm committed configuration
and disabled state; on pending configuration, save reviewed settings
or discard pending edits, refresh and retry. For a partial switch,
verify saved state; if a switch is still required, keep disabled,
preserve source queue, and retry the approved same-device binding.
Do not bypass a sticky authentication rejection or treat identity alone
as success. After all readiness gates pass, test the correctly bound
connection, review privacy settings, then enable. Verify an acknowledged
upload and actual accepted telemetry for the original UUID, record first
receipt UTC/boot/producer and preserve the imported V1 history separately.

## Stop and rollback

If package, origin, readiness, authentication or actual ingestion is
unexpected, disable and stop monitoring; preserve state, queue and
non-secret evidence. Do not erase a queue, reset databases, delete the
device, or revert unrelated network settings. A rollback requires a
separately authorized coherent application/database/package/config
restoration plan. Stop Alpha writers, preserve/reconcile Alpha data,
verify original signed V1 packages and recovery snapshot, verify the
restored original V1 endpoint/owner and valid credential (restoring a
file does not un-revoke a credential), and enable only one writer after
approved verification. No simultaneous V1/V2, blind reverse migration
or deletion. Keep backups and Alpha data.

Use Alpha for daily monitoring, physical checks and the 72-hour soak
before promoting to main for Beta. Compatible Alpha-to-Beta upgrades
retain the existing Beta data, settings and credentials. Later Stable
migration is private, once-only and restricted to retained telemetry
attributable to actual Alpha/Beta use; imported V1 history and earlier
unrelated snapshots are excluded. Preserve first-use receipt/boot
provenance and never infer the start from oldest retained rows.
