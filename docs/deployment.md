# Deployment guide

The monitor uses Supabase and Cloudflare Workers, with `router.nicx.me` as the dashboard and API. Follow the production approval process for changes to hosted services. Use the initial provisioning steps only for a new project.

## 1. Supabase

1. Create a Free organization/project. Choose specific region **South Asia (Mumbai), ap-south-1**. If capacity is unavailable, choose Singapore only after deciding that change. Generate a strong database password and save it in your password manager.
2. Open SQL Editor and run these files in order, each once: `supabase/migrations/202611250001_core.sql`, `202611250002_storage.sql`, `202611250003_cron.sql`. Then apply the remaining migrations in filename order. The sequence sets up schema/RLS/RPCs, the private `router-diagnostics` bucket, latest-state Realtime publication, bounded maintenance, diagnostic receipts and backend fixes. Migration 008 is required before the Worker delivers configured Telegram notifications through the attempt-scoped claim API. On the existing hosted project, compare the actual migration history with the repository SQL before staging an approved migration. The first migrations may have different hosted IDs. Verify equivalent SQL and record the mapping privately. Rehearse pending SQL against disposable data and apply only the reviewed pending migrations in their approved order.
3. Open Authentication → Users and create your owner with an email and strong password. Disable new public signups in Auth settings. Configure the site URL as `https://router.nicx.me` and an exact redirect allowlist. Password login is supported without depending on the shared email sender. Configure your own SMTP for account recovery/invitations if needed; verify current provider allowances before choosing one.
4. Copy the project URL and browser publishable key. Keep the modern secret key (sb_secret_...) separate. In `apps/dashboard/.env.local` set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. `VITE_API_URL` may be omitted for same-origin production.
5. Note your owner UUID for `ADMIN_USER_ID` and `TELEGRAM_OWNER_ID`. It is an identity, not a password.
6. Check Storage: `router-diagnostics` must be private with gzip MIME support. Check Realtime publication: only `public.device_latest`, not raw metrics/logs. Check Cron jobs: successful maintenance each minute and bounded execution-log cleanup.
7. Run `tests/database/hosted-smoke.sql` in the project SQL Editor, selecting the actual channel on its SET LOCAL line. Frozen Beta must not have active telemetry maintenance or live router credentials. Then verify reads as two separate authenticated test users; the local PostgreSQL RLS test is evidence of policy logic, not a replacement for testing the actual project.

Use `python3 -B scripts/dev-stack.py --check` from the monitoring directory to run the full local stack with Docker. Use the embedded PostgreSQL suite for a fast schema and behavior check.

## 2. Cloudflare Worker and secrets

Authenticate with Wrangler in your own account. No paid Workers plan is needed. From the standalone monitor checkout, enter secrets interactively to keep them out of command history.

```sh
pnpm install --frozen-lockfile
pnpm --filter @nicx/worker exec wrangler login
pnpm --filter @nicx/worker exec wrangler secret put SUPABASE_URL
pnpm --filter @nicx/worker exec wrangler secret put SUPABASE_SECRET_KEY
pnpm --filter @nicx/worker exec wrangler secret put ADMIN_USER_ID
```

Review `apps/worker/wrangler.jsonc`: its rate-limit namespace6111 must be unique within your account; `APP_ORIGIN` must exactly match the browser origin. Wrangler can create the Worker when adding its first secret; confirm the account/project name it shows. The privileged Supabase key is never a `VITE_` variable and never installed on the router.

See the [release policy](releases.md#build-inputs) for building and verifying a bundle locally. The standalone production deployment workflow is pending. Keep the existing deployment in place during cutover. Rehearse and approve changes to Cloudflare routes and triggers separately. [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

## 3. Domain

In Cloudflare, confirm `nicx.me` is in the intended account/zone. On the Worker → Settings → Domains & Routes, add custom domain `router.nicx.me`. Review any existing DNS record before replacing it. Wait for HTTPS certificate activation, then open the domain. Keep `APP_ORIGIN=https://router.nicx.me`. No router public IP, inbound ports or ISP bridge mode are involved.

Run read-only checks:

```sh
MONITOR_URL=https://router.nicx.me node scripts/cloud-smoke.mjs
```

PowerShell:

```powershell
$env:MONITOR_URL = 'https://router.nicx.me'
node scripts/cloud-smoke.mjs
```

## 4. Enrollment and live validation

1. Build/install the matching OpenWrt packages using [router.md](router.md). Leave the agent disabled until enrolled.
2. Sign in to the dashboard. Select **Enroll router**, enter a friendly name, and copy the one-use ten-minute token.
3. On the router's local LuCI → Services → Nicx Telemetry, enter the HTTPS endpoint and enrollment token. Enroll, then enable/start telemetry. The long-lived device token is stored locally mode600 and never shown by status APIs.
4. Confirm last successful upload, bounded queue size and stable failed-upload counts in LuCI. Confirm real device, boot, CPU and MemAvailable data on the cloud dashboard. Do not regard an HTTP health response as proof of ingestion.
5. Pause/resume live mode, test another time range, compare observed/received timestamps, inspect logs, and verify the project's Realtime message count.
6. Disconnect only the monitored router's uplink for a controlled maintenance window. Verify RAM buffering, cloud offline alert, reconnection and deduplication. Do not use a failure test that disrupts other people without planning it.
7. Run the benchmark script and observe provider usage over several days before raising frequencies or retention.

## 5. Telegram

Create a Telegram bot using Telegram's official BotFather and obtain your own chat ID through the official Bot API. Do not put bot tokens in browser or router configuration. Set Worker secrets:

```sh
pnpm --filter @nicx/worker exec wrangler secret put TELEGRAM_BOT_TOKEN
pnpm --filter @nicx/worker exec wrangler secret put TELEGRAM_CHAT_ID
pnpm --filter @nicx/worker exec wrangler secret put TELEGRAM_OWNER_ID
```

The configured recipient receives **only** alerts owned by `TELEGRAM_OWNER_ID`. Delivery uses plain text, no remote markup, with leased retries and bounded attempts. Provider/network failures can cause at-least-once delivery; duplicates after an ambiguous provider response are possible. No notifications are sent by local tests. Additional users need separate configured destinations before their notifications can be delivered. Email delivery is not implemented.

Test using a temporary CPU rule below the current measured usage with a short sustain period, observe one opening and one recovery notification, then remove the rule. Do not force OOM, reboot or driver crashes to test alerting.

## 6. GitHub Actions

The standalone monitor CI validates pull requests and pushes to `main`. See the [monitor release policy](releases.md) for the two channels, environment configuration and first Stable verification. The existing production deployment remains in place during cutover.

### Telegram opt-in and delivery migration

After configuring the private Telegram destination, explicitly enable **Enable Telegram alerts** in each desired router's Collection & billing settings. The cloud preference is separate from the agent config to preserve strict PATCH compatibility. The default is off; dashboard alerts continue independently. Only incidents opened strictly after the latest opt-in are queued. Timestamp ties are conservatively ineligible. The delivery claim is restricted to the configured owner and excludes disabled/revoked routers, pre-opt-in entries, exhausted attempts and entries older than 24 hours. Previously leased deliveries can still finish during their short lease. Pending but ineligible historical rows are removed by the existing retention maintenance; project usage distinguishes total pending rows from policy-eligible rows (the latter does not prove a destination is configured). No additional scheduler is required. Apply the new migration before deploying the matching Worker; the legacy unscoped claim returns an empty result during the transition, preventing accidental sends. Existing installations must explicitly opt in after the migration.
