# Monitor releases

`main` is the protected integration branch. Use pull requests and isolated worktrees. Stable uses GitHub releases tagged `vMAJOR.MINOR.PATCH`. Beta uses GitHub prereleases tagged `vMAJOR.MINOR.PATCH-beta.N`. Publish from an exact commit. For an older supported series, branch temporarily from its Stable tag, verify the maintenance patch, and forward-port applicable fixes to `main`.

Every official release carries both monitor APKs and the dashboard and Worker built from the same commit. Release artifacts are built and labeled with the same release version, but installed router packages and the deployed web application do **not** need matching PATCH numbers. Matching `MAJOR.MINOR` is the compatibility contract in either direction. For example, router 1.1.2 and web 1.1.5 may coexist, as may router 1.1.5 and web 1.1.2. PATCH changes must preserve mutual telemetry protocol, database and router-capability compatibility throughout that series. Use a new minor or major series for an incompatible coordinated upgrade. GitHub Latest is for release discovery. Production eligibility also requires verified compatibility with the installed router package.

Use GitHub draft releases to assemble and verify assets before publication. Publishing a release does not authorize activating it. Keep historical Stable releases and one active verified Beta. Keep superseded Beta releases while they are needed for an active deployment, promotion or recovery. GitHub release immutability prevents asset replacement and tag reuse, including reuse after an immutable release is deleted.

## Prepare and publish a release

**Native V2 transition:** official release preparation and the published-release
workflow fail closed for every tag on this transitional source. The agent APK
recipe is already native, while the existing web release helpers still verify
protocol 1. Do not label a native APK as V1 or publish a V2 package alongside a
legacy web bundle. Existing releases and installed V1 rollback artifacts are
unchanged. Ordinary CI and local test-key package rehearsals remain available;
they do not establish production signing trust. Replace this temporary guard
only when the coherent V2-only package, web, schema and readiness contract is
verified. The historical release procedure below is not currently executable.

Use a clean checkout of a commit already merged into protected main and passing its main-branch CI run. Install the locked pnpm dependencies and prepare the firmware-compatible OpenWrt SDK with the two package recipe links pointing into that checkout. Keep the trusted firmware signing key pair outside version control. The SDK is only needed on your local builder, not on the GitHub deployment runner.

```sh
pnpm install --frozen-lockfile
tag=v1.1.2-beta.1
# Set VITE_SUPABASE_ANON_KEY to the Beta project's browser publishable key first.
scripts/prepare-monitor-release.sh "$tag" "$SDK" "$OUTPUT" "$SIGNING_PRIVATE_KEY" "$SIGNING_PUBLIC_KEY" --draft
```

Use a new output directory outside the checkout. Omit `--draft` to build only. The helper builds both noarch APKs, verifies their signatures locally, builds the web bundle for the tag's channel, and checksums the two APKs, bundle, signing fingerprint and source commit. `v1.1.1-beta.1` maps to APK `1.1.1_beta1-r1`, while `v1.1.1` maps to `1.1.1-r1`. Do not reuse an existing release tag or modify a published release. Check actual APK ordering and router trust before installing any new series.

Review the GitHub draft and publish only after approval. The
`Verify or explicitly activate monitor release` workflow uses
`release.published` for **artifact verification only**. Neither Beta nor
Stable publication starts a deployment job or requests hosted database or
Worker credentials. The verification checks protected-main ancestry, exact
main CI, immutable published assets, channel flags and bundle provenance.
The temporary all-tag official fence above still blocks both channels.

Activation is a separate, explicitly approved workflow dispatch at the exact
published **tag** (not a branch), with the boolean `activate` confirmation
set to true. It requires the same verification and revalidates the immutable
release ID and exact assets before checking compatibility, schema and target
credentials in the channel-specific protected environment.
Never dispatch against an intermediate stack layer. An activation failure
does not change publication status or automatically roll back. Superseded
releases remain ineligible for ordinary activation; investigate failures
before approving a corrected release or separately authorized recovery.

For the first native V2 Beta, actual physical router testing, hosted
testing (including provider quota/CPU/egress measurements), and the 72-hour
soak are explicitly deferred, not passed. Local regression, offline
migration/rollback, exact signed-target compatibility, artifact and CI gates
remain mandatory. Initial Beta publication alone is not a hosted test or
Preview setup. Those deferred checks remain required before Stable promotion
or production cutover. Do not send synthetic Beta data or consume hosted
test resources while the deferral applies.

## Environments

| Channel | GitHub environment | Cloudflare Worker | URL |
| --- | --- | --- | --- |
| Beta prerelease | preview | nicx-router-monitor (native Preview: beta) | https://beta.router.nicx.me |
| Stable release | production | nicx-router-monitor | https://router.nicx.me |

Preview is a persistent named native Cloudflare Worker Preview under the same Worker as Production. The release workflow uses `wrangler preview --name beta --ignore-base-config` with a temporary configuration pointing at the verified release bundle and `no_bundle: true`. Production uses `wrangler deploy`. Preview uses the custom hostname beta.router.nicx.me through Preview routing on router.nicx.me. The account URL https://beta-nicx-router-monitor.nicx.workers.dev is an explicitly allowed fallback. A stable release must first enable the Preview routing flag on the production custom domain; DNS and TLS issuance may take time. Do not disable certificate verification. Its variables, secret, and rate-limit namespace are independent. Native Previews do not run Worker Cron Triggers; Beta database telemetry maintenance is intentionally disabled for the point-in-time testing snapshot; its cron-log cleanup may remain enabled. Production retains its existing Worker and database cron jobs. Scheduled Worker logic is covered by tests, not invoked automatically in Preview. Do not configure external notification destinations in Preview. The temporary Preview deployment configuration contains only Beta bindings, no production routes or triggers. The copied Beta snapshot has no live router credentials and is not continually synchronized. Keep both Supabase projects separate, and keep release immutability enabled. Configure protected environment approval and tag-only policies: preview accepts `v*-beta.*`; production accepts Stable tags only. The workflow also verifies exact release/channel flags. Do not rely on the confirmation input alone as approval. No production secrets are repository-wide. The previous manual Development Preview workflow is retired.

For **each** GitHub environment, configure:

- Secrets: `CLOUDFLARE_API_TOKEN` (restricted to the relevant account and required Workers permissions), `SUPABASE_SECRET_KEY` (the matching project's backend-only secret key), and `SUPABASE_DB_URL` (the matching project's direct or session-pooler PostgreSQL URI on port 5432, with no URI query parameters). The deployment check uses a read-only transaction and TLS certificate/hostname verification; the database login remains privileged, so scope this secret to the protected release environment.
- Variables: `SUPABASE_DB_CA` (the matching project's PEM server CA certificate from Supabase connection settings), and `SIGNING_KEY_SHA256` (SHA-256 of the trusted signing public key in DER form). Obtain the fingerprint from the verified firmware package key, not an arbitrary new release. Firmware manifests use the SHA-256 of the public PEM file bytes, whereas monitor release metadata uses the DER fingerprint. Verify the PEM against the firmware manifest first, then derive the monitor value with `openssl pkey -pubin -in public-key.pem -outform DER | sha256sum`; the two hashes are not directly interchangeable. The release helper verifies the actual APK signatures on the local SDK; the deployment workflow checks the recorded fingerprint and immutable artifact digests rather than independently re-verifying APK signatures.

Set secrets via GitHub Settings → Environments or `gh secret set NAME --env ENVIRONMENT` with private input. Never paste keys or database passwords into chat or commit them. If this setup is incomplete, deployment fails before calling Cloudflare. The first Beta deployment also needs its own backend secret and database schema; it must not use Production credentials.

The preflight checks exact schema migration identities (including the already verified historical Supabase migration aliases) and the accepted agent inventory for active, non-revoked routers. Production requires at least one router with recent accepted telemetry and all active routers within the release's MAJOR.MINOR series. Preview can be empty for initial testing; credential-free frozen imports are not treated as active agents. Every credential-bearing Preview router and every non-revoked Production router whose version is unknown, stale, or outside the series blocks deployment. PATCH, beta suffix and APK revision are not compared for compatibility. This deliberately uses the most recent boot inventory, not an unverified operator version claim. If changing to an incompatible minor/major series, coordinate the schema and router upgrade separately; the workflow never runs one-time data transformations or applies schema changes. Database state must be prepared before separately authorized activation; artifact-only publication does not establish hosted readiness.

The normal development loop remains PR → CI → merge to main → prepare a draft → publish. The published release verifies its assets only. Separately approved tag-scoped activation deploys the verified web bundle; neither action installs packages or reboots a router. For a compatible web-only change you can leave the installed router package untouched. Preserve historical stable releases and only one active Preview deployment; old Beta assets can be retained for audit/recovery. Keep tags unique even when cleaning old prereleases.

## Coordinated 1.1 billing cutover

This is a coordinated latest-only upgrade. Pause router ingestion and old dashboard use, take and verify a complete database backup, and record the UTC instant at which the modern billing ledger starts receiving observations. Apply the required schema migrations in order. Run the private operator-led data migration before deploying the matching Worker/dashboard and upgrading the router packages. Do not enable old API aliases or config conversions. Keep all original UTC timestamps and device identities.

The production cutover is already complete. The one-time data transformation and repair utilities, verified backups, original UTC daily CSV and frozen overlap CSV are retained privately by the operator, not shipped in the repository or run by CI. The versioned schema migrations remain in `supabase/migrations/`. Fresh installations need only the schema migrations. A restore from an older deployment requires an operator-led offline migration from a verified backup, with ingestion paused, exact overlap reconciliation, checksums and a rollback rehearsal. Never reconstruct a frozen overlap from a live modern ledger. See verification.md for the measured historical recovery. Imported source days crossing billing boundaries cannot be accurately redistributed without missing sub-day evidence.

New devices follow the router's reported IANA timezone for billing and display by default. Existing explicit billing timezones are preserved (the previously hard-coded Asia/Kolkata value is indistinguishable from an intentional override, so select Follow router if desired). Display selection is stored in the browser; billing selection is stored on the device record. UTC is used until a valid router zone arrives. If upgrading an old single-line credential, rotate the credential for the existing device in the dashboard and enter it in LuCI while retaining the same endpoint and device ID. Do not silently bind an old unscoped credential to an unverified origin.

The release preflight keeps Production isolated until the installed package and matching minor-series compatibility are confirmed. A fresh installation may start at v1.1.0-beta.1. A newer upstream SDK is suitable for noarch packaging smoke checks only; use verified firmware-compatible dependency feed and signature verification before installation.

For a prepared dedicated SDK with both recipe symlinks and configured signing keys, `scripts/build-monitor-apks.sh "$SDK" v1.1.0-beta.1 "$OUTPUT"` builds only the two noarch recipes directly, verifies signatures against the selected public key and writes checksums, signing-key fingerprint, and source commit. The checkout must be clean. It does not rebuild or bundle runtime dependencies, publish a release, or install anything. Use a new output directory. A temporary SDK-generated signing key is for test validation, not evidence of router trust. To sign with a verified firmware release key, append the private-key and public-key file paths to the command. The script uses the key in place, validates that the pair matches, and never copies the private key into the output. Confirm the public key against a checksum-verified APK from the installed firmware release, and confirm the installed router trusts it before installation. Keep private keys protected outside version control.

New private diagnostic archive creation is disabled in native Beta Preview because it does not execute the scheduled storage-deletion drain. Existing archive pointers can still be read and their authorized download links prepared. Beta bundles hide the create action; the Worker independently rejects creation using the configured Preview binding. Production archive behavior is unchanged. This does not clean up any pre-existing Beta storage objects or deletion outbox; inspect those explicitly before a future snapshot import.

Beta dashboards use a frozen historical preset ending at the selected router's recorded last contact (plus 1 ms for an exclusive upper bound; creation time is the fallback for a never-contacted router). Preset durations no longer advance with the browser clock. Beta has manual refresh, no automatic polling or Realtime subscription, and separate saved range preferences. Billing uses the same recorded cutoff. Frozen history selects from physically retained raw rows and rollup tiers rather than assuming that data has been pruned according to today's date; it uses a single bounded resolution, preferring finer available tiers with comparable coverage. Rollup boundaries and gaps remain estimates. This is not an assertion that contact time equals the final effective sample time, or that every historical observation is still retained.

### Optional V2 Telegram delivery

The experimental V2 outbox has an independently configured private-chat adapter. It remains disabled unless the V2 runtime and `V2_TELEGRAM_ENABLED=1` are both explicitly enabled. Use a separate dedicated bot with `V2_TELEGRAM_BOT_TOKEN`, a positive private `V2_TELEGRAM_CHAT_ID`, and `V2_TELEGRAM_OWNER_ID` (the exact V2 Supabase Auth UUID). Supply these through approved Worker secret configuration, never tracked files or chat. Do not reuse the legacy V1 bot token. Native Preview delivery stays disabled; it has no cron trigger. Owner device-level opt-in and transactional lease authorization are required. No external sends are made by local tests. The two-message scheduled bound and per-chat pacing remain; no paid broadcasts, no raw log or diagnostic contents, no automatic retry within an invocation. Provider acceptance is not an end-user receipt, and ambiguous attempts may duplicate. Configure or test a real destination only after separate deployment and delivery authorization.
