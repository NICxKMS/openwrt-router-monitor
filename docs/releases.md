# Monitor releases

`main` is the protected integration branch. Use pull requests and isolated worktrees. Stable uses GitHub releases tagged `vMAJOR.MINOR.PATCH`. Beta uses GitHub prereleases tagged `vMAJOR.MINOR.PATCH-beta.N`. Publish from an exact commit. For an older supported series, branch temporarily from its Stable tag, verify the maintenance patch, and forward-port applicable fixes to `main`.

Every official release carries both monitor APKs and the dashboard and Worker built from the same commit. Release artifacts are built and labeled with the same release version, but installed router packages and the deployed web application do **not** need matching PATCH numbers. Matching `MAJOR.MINOR` is the compatibility contract in either direction. For example, router 1.1.2 and web 1.1.5 may coexist, as may router 1.1.5 and web 1.1.2. PATCH changes must preserve mutual telemetry protocol, database and router-capability compatibility throughout that series. Use a new minor or major series for an incompatible coordinated upgrade. GitHub Latest is for release discovery. Production eligibility also requires verified compatibility with the installed router package.

Use GitHub draft releases to assemble and verify assets before publication. Keep historical Stable releases and one active verified Beta. Keep superseded Beta releases while they are needed for an active deployment, promotion or recovery. GitHub release immutability prevents asset replacement and tag reuse, including reuse after an immutable release is deleted.

## Prepare and publish a release

Use a clean checkout of a commit already merged into protected main and passing its main-branch CI run. Install the locked pnpm dependencies and prepare the firmware-compatible OpenWrt SDK with the two package recipe links pointing into that checkout. Keep the trusted firmware signing key pair outside version control. The SDK is only needed on your local builder, not on the GitHub deployment runner.

```sh
pnpm install --frozen-lockfile
tag=v1.1.1-beta.1
# Set VITE_SUPABASE_ANON_KEY to the Beta project's browser publishable key first.
scripts/prepare-monitor-release.sh "$tag" "$SDK" "$OUTPUT" "$SIGNING_PRIVATE_KEY" "$SIGNING_PUBLIC_KEY" --draft
```

Use a new output directory outside the checkout. Omit `--draft` to build only. The helper builds both noarch APKs, verifies their signatures locally, builds the web bundle for the tag's channel, and checksums the two APKs, bundle, signing fingerprint and source commit. `v1.1.1-beta.1` maps to APK `1.1.1_beta1-r1`, while `v1.1.1` maps to `1.1.1-r1`. Do not reuse an existing release tag or modify a published release. Check actual APK ordering and router trust before installing any new series.

Review the GitHub draft, then publish it from GitHub (or use `gh release edit "$tag" --draft=false` with your operator login). The `Deploy monitor release` workflow uses the `release.published` event. It does not run on draft creation, tag pushes, PRs or ordinary main pushes. It checks the immutable release's asset digests, exact tag commit, successful main CI, channel flags and bundle provenance. It deploys the exact Worker/dashboard bundle from the release without rebuilding it. The release is still published if deployment fails; inspect the Actions run and fix the environment or publish a corrected higher version as appropriate. Rerunning the most recent release is allowed; rerunning a superseded version in the same channel is rejected. A failed post-deployment smoke check requires operator investigation; it is not an automatic rollback.

## Environments

| Channel | GitHub environment | Cloudflare Worker | URL |
| --- | --- | --- | --- |
| Beta prerelease | preview | nicx-router-monitor-beta | https://router-beta.nicx.me |
| Stable release | production | nicx-router-monitor | https://router.nicx.me |

Preview is persistent and isolated, not a per-PR temporary Worker preview. Keep both Supabase projects separate, and keep release immutability enabled. Configure the preview environment with a tag-only policy for `v*-beta.*`; production uses a tag-only `v*` policy and the workflow additionally rejects prerelease flags/tags. No production secrets are repository-wide. The previous manual Development Preview workflow is retired.

For **each** GitHub environment, configure:

- Secrets: `CLOUDFLARE_API_TOKEN` (restricted to the relevant account and required Workers permissions), `SUPABASE_SECRET_KEY` (the matching project's backend-only secret key), and `SUPABASE_DB_URL` (the matching project's direct or session-pooler PostgreSQL URI on port 5432, with no URI query parameters). The deployment check uses a read-only transaction and TLS certificate/hostname verification; the database login remains privileged, so scope this secret to the protected release environment.
- Variables: `SUPABASE_DB_CA` (the matching project's PEM server CA certificate from Supabase connection settings), and `SIGNING_KEY_SHA256` (SHA-256 of the trusted signing public key in DER form). Obtain the fingerprint from the verified firmware package key, not an arbitrary new release. The release helper verifies the actual APK signatures on the local SDK; the deployment workflow checks the recorded fingerprint and immutable artifact digests rather than independently re-verifying APK signatures.

Set secrets via GitHub Settings → Environments or `gh secret set NAME --env ENVIRONMENT` with private input. Never paste keys or database passwords into chat or commit them. If this setup is incomplete, deployment fails before calling Cloudflare. The first Beta deployment also needs its own backend secret and database schema; it must not use Production credentials.

The preflight checks exact schema migration identities (including the already verified historical Supabase migration aliases) and the accepted agent inventory for active, non-revoked routers. Production requires at least one router with recent accepted telemetry and all active routers within the release's MAJOR.MINOR series. Preview can be empty for initial testing. Any active router whose version is unknown, stale, or outside the series blocks deployment. PATCH, beta suffix and APK revision are not compared for compatibility. This deliberately uses the most recent boot inventory, not an unverified operator version claim. If changing to an incompatible minor/major series, coordinate the schema and router upgrade separately; the workflow never runs one-time data transformations or applies schema changes. Database state must be prepared before release publication.

The normal development loop remains PR → CI → merge to main → prepare a draft → publish. The published release automatically deploys its web bundle; it does not install packages or reboot a router. For a compatible web-only change you can leave the installed router package untouched. Preserve historical stable releases and only one active Preview deployment; old Beta assets can be retained for audit/recovery. Keep tags unique even when cleaning old prereleases.

## Coordinated 1.1 billing cutover

This is a coordinated latest-only upgrade. Pause router ingestion and old dashboard use, take and verify a complete database backup, and record the UTC instant at which the modern billing ledger starts receiving observations. Apply the required schema migrations in order. Run the private operator-led data migration before deploying the matching Worker/dashboard and upgrading the router packages. Do not enable old API aliases or config conversions. Keep all original UTC timestamps and device identities.

The production cutover is already complete. The one-time data transformation and repair utilities, verified backups, original UTC daily CSV and frozen overlap CSV are retained privately by the operator, not shipped in the repository or run by CI. The versioned schema migrations remain in `supabase/migrations/`. Fresh installations need only the schema migrations. A restore from an older deployment requires an operator-led offline migration from a verified backup, with ingestion paused, exact overlap reconciliation, checksums and a rollback rehearsal. Never reconstruct a frozen overlap from a live modern ledger. See verification.md for the measured historical recovery. Imported source days crossing billing boundaries cannot be accurately redistributed without missing sub-day evidence.

New devices follow the router's reported IANA timezone for billing and display by default. Existing explicit billing timezones are preserved (the previously hard-coded Asia/Kolkata value is indistinguishable from an intentional override, so select Follow router if desired). Display selection is stored in the browser; billing selection is stored on the device record. UTC is used until a valid router zone arrives. If upgrading an old single-line credential, rotate the credential for the existing device in the dashboard and enter it in LuCI while retaining the same endpoint and device ID. Do not silently bind an old unscoped credential to an unverified origin.

The release preflight keeps Production isolated until the installed package and matching minor-series compatibility are confirmed. A fresh installation may start at v1.1.0-beta.1. A newer upstream SDK is suitable for noarch packaging smoke checks only; use verified firmware-compatible dependency feed and signature verification before installation.

For a prepared dedicated SDK with both recipe symlinks and configured signing keys, `scripts/build-monitor-apks.sh "$SDK" v1.1.0-beta.1 "$OUTPUT"` builds only the two noarch recipes directly, verifies signatures against the selected public key and writes checksums, signing-key fingerprint, and source commit. The checkout must be clean. It does not rebuild or bundle runtime dependencies, publish a release, or install anything. Use a new output directory. A temporary SDK-generated signing key is for test validation, not evidence of router trust. To sign with a verified firmware release key, append the private-key and public-key file paths to the command. The script uses the key in place, validates that the pair matches, and never copies the private key into the output. Confirm the public key against a checksum-verified APK from the installed firmware release, and confirm the installed router trusts it before installation. Keep private keys protected outside version control.
