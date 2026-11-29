# Monitor releases

`main` is the protected integration branch. Use pull requests and isolated worktrees. Stable uses GitHub releases tagged `vMAJOR.MINOR.PATCH`. Beta uses GitHub prereleases tagged `vMAJOR.MINOR.PATCH-beta.N`. Publish from an exact commit. For an older supported series, branch temporarily from its Stable tag, verify the maintenance patch, and forward-port applicable fixes to `main`.

Every official release carries both monitor APKs and the dashboard and Worker built from the same commit. The version is shared across both components. Matching `MAJOR.MINOR` identifies the compatibility series. PATCH requires verified mutual compatibility, including the telemetry protocol, database schema and router capabilities. Use a new series for a coordinated upgrade. GitHub Latest is for release discovery. Production eligibility also requires verified compatibility with the installed router package.

Use GitHub draft releases to assemble and verify assets before publication. Keep historical Stable releases and one active verified Beta. Keep superseded Beta releases while they are needed for an active deployment, promotion or recovery. GitHub release immutability prevents asset replacement and tag reuse, including reuse after an immutable release is deleted.

## Build inputs

Both OpenWrt recipes accept the same explicit `NICX_MONITOR_RELEASE_VERSION` for standalone release builds. In a disposable, prepared OpenWrt APK SDK, follow the [recipe setup](router.md#build-the-two-packages), then pass the mapped version as the environment variable:

```sh
SDK=/absolute/path/to/prepared-openwrt-sdk
tag=v1.0.1-beta.1
apk_version=$(python3 -B scripts/release_version.py "$tag") &&
  NICX_MONITOR_RELEASE_VERSION="${apk_version%-r1}" make -C "$SDK" \
  package/nicx-telemetry/compile package/luci-app-nicx-telemetry/compile
```

Stable `v1.0.1` maps to `1.0.1-r1`, Beta `v1.0.1-beta.1` to `1.0.1_beta1-r1`. Start above `1.0.0` when replacing legacy `1.0.0-rN` packages. Existing pinned firmware feed builds use their recipe defaults. Before an official release, use actual APK tooling to verify ordering, signatures, dependencies and installation on the supported platform.

Build the web archive from the same clean checkout. Set `VITE_SUPABASE_ANON_KEY` to the target project's browser publishable key and choose an output directory outside the checkout.

```sh
OUTPUT=/absolute/path/to/monitor-release-output
mkdir -p "$OUTPUT" &&
  python3 -B scripts/monitor-bundle.py build "$OUTPUT/monitor-bundle.tar.gz" \
  --source-commit "$(git rev-parse HEAD)" --channel beta
```

Use `--channel stable` for Production assets. The command only builds. The archive contains the Worker code, static files and source commit.

## Environment and cutover status

Wrangler defines Production at `router.nicx.me` and Beta at `router-beta.nicx.me` with separate Supabase project references. Set the Beta Worker runtime `SUPABASE_SECRET_KEY` using the Beta project. Build its browser assets with that project's publishable key. Keep Production credentials in Production. Temporary PR Previews belong under the Beta Worker, with test data and Cloudflare Access before sharing private content.

The previous Production workflow was disabled and depended on firmware draft metadata and a helper absent in this repository. Standalone publication and Production automation remain pending until signed package verification, authenticated installed-package evidence and the compatibility gate are tested together. A health response alone does not establish which package is installed or whether telemetry is being accepted.

Before the first Stable release, capture the installed APK versions, a fresh accepted telemetry sample from the same router, the actual Worker version and database migration history. Verify the recovery artifacts against the installed router and retain them. Resolve the live Worker source provenance before treating it as a verified Stable baseline. Keep existing production data and deployment in place while verifying that baseline.

## Coordinated 1.1 billing cutover

This is a coordinated latest-only upgrade. Pause router ingestion and old dashboard use, take and verify a complete database backup, and record the UTC instant at which the modern billing ledger starts receiving observations. Apply the required schema migrations in order. Run the separate local data migration below before deploying the matching Worker/dashboard and upgrading the router packages. Do not enable old API aliases or config conversions. Keep all original UTC timestamps and device identities.

From the repository root, use a dedicated libpq service (credentials in a private .pgpass or other supported credential store), not a connection string in shell history:

```sh
PGSERVICE=nicx-migration python3 scripts/migrate-monitor-data.py --cutover UTC_CUTOVER_TIMESTAMP
PGSERVICE=nicx-migration python3 scripts/migrate-monitor-data.py --cutover UTC_CUTOVER_TIMESTAMP \
  --apply --backup-confirmed --archive-dir ~/nicx-monitor-migration
```

Replace UTC_CUTOVER_TIMESTAMP with the real UTC ISO timestamp. Preview executes and rolls back all SQL. Apply requires backup confirmation and writes an exact, private CSV plus checksum of the old UTC daily totals. The migration normalizes device settings, converts identifiable historical Wi-Fi snapshots, repairs validity counts for complete retained rollups, and backfills only unoccupied complete pre-cutover billing buckets from retained raw interface deltas. Existing modern buckets are not overwritten. Recovered historical billing intervals are marked uncertain, and missing data is not invented. Raw telemetry, logs, diagnostics, alerts, sessions, client names, and credentials otherwise remain in place. Expired raw observations cannot be reconstructed at quarter-hour precision from daily totals. The original table is retired from online reads and maintenance but retained for audit; no automatic deletion. The offline workflow also imports the original UTC day totals and freezes the recovered ledger overlap before ingestion resumes. The modern schema exposes these day-precision imports through owner-only reads; billing-cycle reconciliation subtracts the frozen overlap, never the current ledger. Do not rerun initial cutover on a live modern ledger. For an earlier completed cutover, replay the verified original backup with the exact original retention state and offline SQL, confirm recovered bucket count and byte totals against the committed cutover record, and export the recovered per-UTC-day/interface totals to a private CSV. Then preview and apply the separate repair using `scripts/import-bandwidth-history.py --cutover UTC_CUTOVER_TIMESTAMP --recovered-ledger-csv PATH --recovered-ledger-sha256 VERIFIED_SHA256`, adding `--apply --backup-confirmed` only after verifying the preview and backup. Source intervals that cross a billing-cycle boundary cannot be reallocated without missing sub-day evidence.

New devices follow the router's reported IANA timezone for billing and display by default. Existing explicit billing timezones are preserved (the previously hard-coded Asia/Kolkata value is indistinguishable from an intentional override, so select Follow router if desired). Display selection is stored in the browser; billing selection is stored on the device record. UTC is used until a valid router zone arrives. If upgrading an old single-line credential, rotate the credential for the existing device in the dashboard and enter it in LuCI while retaining the same endpoint and device ID. Do not silently bind an old unscoped credential to an unverified origin.

The earlier release model keeps Production isolated until the package is installed and the matching minor-series compatibility is confirmed. A fresh installation may start at v1.1.0-beta.1. A newer upstream SDK is suitable for noarch packaging smoke checks only; use verified firmware-compatible dependency feed and signature verification before installation.

For a prepared dedicated SDK with both recipe symlinks and configured signing keys, `scripts/build-monitor-apks.sh "$SDK" v1.1.0-beta.1 "$OUTPUT"` builds only the two noarch recipes directly, verifies signatures against the selected public key and writes checksums, signing-key fingerprint, and source commit. The checkout must be clean. It does not rebuild or bundle runtime dependencies, publish a release, or install anything. Use a new output directory. A temporary SDK-generated signing key is for test validation, not evidence of router trust. To sign with a verified firmware release key, append the private-key and public-key file paths to the command. The script uses the key in place, validates that the pair matches, and never copies the private key into the output. Confirm the public key against a checksum-verified APK from the installed firmware release, and confirm the installed router trusts it before installation. Keep private keys protected outside version control.

### First isolated Beta deployment

The Beta Worker is a distinct service named `nicx-router-monitor-beta`. Use the Beta Supabase project's publishable key for the dashboard, and its own backend secret for the Worker. Never substitute Production or Development Preview credentials. Verify the Beta migrations and cron job first. From the repository root, set the two browser build variables for Beta and build only the dashboard:

```sh
VITE_SUPABASE_URL=https://bjpyiselwmzxfdnnubgo.supabase.co \
VITE_SUPABASE_ANON_KEY="$BETA_PUBLISHABLE_KEY" VITE_API_URL='' \
pnpm --filter @nicx/dashboard build
cd apps/worker
pnpm exec wrangler deploy --env beta --dry-run
```

For the initial real deployment, obtain the Beta-only secret through the Supabase project dashboard. Supply it in a restricted, temporary JSON file with the `SUPABASE_SECRET_KEY` property; pass that file with `wrangler deploy --env beta --secrets-file "$BETA_SECRETS_FILE"` and securely remove the temporary file. Never commit, print, or paste that file into chat. Verify the Beta health endpoint and private owner access before any router enrollment. The Beta database's pg_cron owns SQL maintenance; the Beta Worker handles external cleanup on its explicit five-minute schedule.
