# V2 deployment and environment guide

The target is a single coordinated protocol-2 release, with a native OpenWrt
agent, LuCI, Worker, dashboard and selected schema. The currently installed
router and hosted V1 environment must remain unchanged until an explicitly
authorized cutover. This guide is preparation guidance, not permission to
apply SQL, rotate secrets, deploy or install packages.

See [release policy](releases.md) for the exact qualification, publication,
activation and same-device migration sequence. The official release fence
is still enabled. Do not use the previous release's provisioning instructions
for the V2 schema.

## Local qualification

Use Node 24 and the repository's frozen pnpm lock, PostgreSQL 17 disposable
fixtures, native host tests, matching firmware SDK/feed rehearsals and local
browser fixtures. Historical SQL and regression fixtures are isolated from
the active installation path. The full development-stack transition remains
an open validation gate; do not use the previous V1 seed/launcher as V2 proof.
Do not direct synthetic traffic or readiness probes at either hosted project
during preparation.

The selected schema consists of the seven ordered files recorded in
`tests/database/fixture-lineage.json` and documented in
[the V2 architecture](../v2/README.md). After confirming the checkout is the exact reviewed commit, set `COMMIT=$(git rev-parse HEAD)` and use
`python3 scripts/schema_identity.py --source-commit "$COMMIT"` to verify their
committed identity offline. A source digest alone does not prove live catalog,
access policy, migration ledger or credential readiness.

## Hosted target configuration

Keep the existing owner account and device association. Preserve the original
UUID; stop the cutover if the original UUID and owner cannot be preserved. An approved private local-only telemetry import must
retain available privacy-permitted history, exact totals and original
provenance. No settings, preferences, alert rules, client-name configuration,
old credentials or salts are imported. Do not create a second device to
perform this cutover. Resolve outstanding storage deletion/object obligations
before retiring old maintenance. Revoke the old credential and preserve the required private rollback backup before removing retained local credential files (which may survive uninstall or sysupgrade) as described in the [fresh setup guide](router-fresh-setup.md). See the release runbook for backup and rollback requirements.

The production Worker remains `nicx-router-monitor` at
`https://router.nicx.me`; Alpha and Beta use its persistent named Preview `beta` at
`https://beta.router.nicx.me` (with the configured workers.dev fallback).
The targets use distinct Supabase projects and rate-limit namespaces. Verify
the existing custom-domain/account association; do not replace DNS or routes
as part of local preparation. Preview must have no production routes,
scheduled triggers or notification delivery. Configure the independently
approved Beta-only database Cron job described in the [release policy](releases.md#persistent-beta-maintenance-separately-authorized-provider-setup);
no second Worker or HTTP maintenance route. Keep Production scheduling
unchanged. Beta is the actual prerelease monitoring environment, not a
database that may be reset between upgrades.

The browser receives only its target project URL and publishable key. Backend
secret keys and database credentials are confined to the corresponding
protected GitHub environment. Use the modern Supabase secret key, never a
browser variable or router setting. The production admin owner UUID is an
identity, not a secret. Keep public signup disabled and use exact approved
Auth redirect origins. Do not copy legacy backend credentials to Preview.

The first Alpha is a private local release from the exact successful
integration tip, targeting the named Beta Preview only. See
[Alpha preparation](alpha-first.md). The ordinary official workflow is
unchanged: it verifies immutable release assets and exact protected-main push
CI on publication; activation is a separate owner-confirmed dispatch at
the published tag. Both channel-specific approvals and exact environment
readiness must pass. Never activate an intermediate component PR or a
candidate-only local bundle.

## Router and post-activation verification

During the approved transition, retire the old producers and maintenance,
apply and verify the selected schema, import telemetry with the private tool,
and rotate a fresh V2 credential for the same logical device. For initial V1-to-V2 only, the owner
manually installs the approved package pair, establishes fresh disabled
settings in LuCI and verifies the exact existing-device binding before
enabling collection. Do not assume an upgrade automatically replaces old
conffiles, and do not re-enroll the existing router as a new device. Before fresh binding, ensure old credential files under `/etc/nicx-telemetry/` have been removed locally only after server-side revocation and preservation of the required private rollback backup. Do not remove the newly issued credential.

Compatible Alpha/Beta upgrades retain the existing Beta binding, credentials
and queue. For a later Stable transition, use the one-time private interval
transfer in the release policy; keep the router disabled until the prepared
Production binding and fresh credential are verified. Record the first-use
Alpha/Beta baseline before initial Alpha ingestion.

Only after authorized activation, verify the selected HTTPS origin using the
V2 smoke helper, for example:

```sh
MONITOR_URL=https://beta.router.nicx.me node scripts/cloud-smoke.mjs
```

This checks protocol liveness, destination environment identity, anonymous rejection, V1 retirement and basic
dashboard security headers. It does not establish database readiness, owner
isolation, producer registration or accepted telemetry. Verify those
separately for the original logical device, with an explicit boot/counter
baseline and cutover gap.

## Optional Telegram delivery

Preview does not send notifications. Production may use an explicitly
configured fresh V2-only bot token and private recipient, with the matching
`V2_TELEGRAM_BOT_TOKEN`, `V2_TELEGRAM_CHAT_ID` and
`V2_TELEGRAM_OWNER_ID` secret names. Separately require the approved production runtime gate `V2_TELEGRAM_ENABLED=1`; leave it unset until activation is authorized. Preview must never enable it. Do not copy the previous bot
configuration or owner opt-ins. Configure only after owner approval, verify
the actual V2 Worker contract, and enable the intended device's fresh
notification policy explicitly. The operator-only helper requires an explicit
owner UUID and `--confirm-fresh-v2`; it does not load old setup state. Delivery is at least once with bounded
retry; email delivery is not implemented. No notification delivery or
provider traffic is part of local preparation.

Physical router testing, hosted measurements and the 72-hour soak remain
performed during Alpha daily use before Beta promotion to main. They have
not yet passed. See [acceptance checklist](implementation-checklist.md) and
[limitations](limitations.md).
