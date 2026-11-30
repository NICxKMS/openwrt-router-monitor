# Nicx Router Monitor

Scope: this repository. It owns the router monitoring packages and web application. Firmware builds belong to NICxKMS/openwrt-jidu6111. Physical router changes require owner authorization.

## Branch policy

| Branch | Purpose | Lifecycle |
| --- | --- | --- |
| `main` | Protected integration branch for both components. | Permanent. |
| Temporary branches | Pull requests and maintenance from an immutable Stable tag. | Retire after merge or forward-port, once safe. |

- Use separate worktrees and target regular monitoring PRs at `main`.
- Stable and Beta are GitHub release channels. An exact release tag identifies both components. Follow [release policy](docs/releases.md) before publishing or deploying.

## Pull request structure and lifecycle

- Keep one permanent integration branch, `main`. Stable and Beta are release channels, not permanent feature branches. Use isolated temporary worktrees; inspect all open PRs and their actual diffs before starting.
- Prefer one cohesive PR per independently reviewable, testable outcome. Extend the existing PR for corrections, follow-up tests, review findings and related documentation. Do not open a new PR for each small fix or create competing PRs for the same files.
- Target `main` by default. Stack only when a real source/build dependency prevents independent review. A child targets its immediate parent branch, not `main`; keep stacks shallow. State the dependency and review/merge order in both descriptions. Before validating a child, incorporate the exact current parent head without losing either history. After a parent is merged with approval, re-check ancestry and the child diff before retargeting; do not squash a parent with open dependent PRs unless the stack is explicitly reconciled and verified.
- Keep cross-repository work in its owning repository. Link counterpart PRs and document shared contracts, compatible artifacts, migration order and acceptance gates; do not duplicate source or create a cross-repository pseudo-stack.
- When overlapping PRs must be consolidated, archive their remote head/base identities and diffs; integrate all committed work and any authorized outstanding edits without overwriting another worktree. Compare ancestry, changed paths, actual evolved hunks, features and regression tests against each old PR. Test the combined head. Close old PRs as superseded only after verification and explicit authorization, linking both directions. Preserve their branches and discussions; closing a PR is not merging it. Reorganization alone must leave source trees and branch heads unchanged.
- Keep active PRs as drafts until maintainer-approved readiness. No merge, force-push, history rewrite, branch deletion, release publication, hosted migration or live device change without explicit owner authorization. Never bypass required checks.
- Use the repository PR template for new PRs; update the maintained description of existing PRs when scope, base, dependencies, supersession, validation or blockers change. Record exact tested revisions and distinguish passing, pending, skipped and untested checks. Preserve relevant reviewer discussions and generated review sections; never let stale test counts or branch descriptions imply acceptance. A green CI result is not a hardware or hosted migration result.
- Independently verify review findings in code, fix valid defects with focused tests, and resolve threads only after checking the fix (or explaining why the finding does not apply). Before handoff, check the remote head, base, draft status, CI and unresolved threads; report any outstanding acceptance gates.

Monitoring owns agent, LuCI, dashboard, API, database and monitoring release tooling. Keep interdependent end-to-end changes together when splitting them would make individual PRs misleading or incomplete. Firmware support belongs in the firmware repository.

## Architecture and conventions
- pnpm workspace; React/Vite dashboard, Hono Worker, shared Zod wire schema, PostgreSQL migrations, BusyBox ash agent and LuCI packages.
- No inbound router access, remote shell, direct database credentials on routers, sample data in production, or disabled TLS checks.
- UTC in storage; display Asia/Kolkata by default. Unsupported values are null/absent with capability explanations.
- Keep common gauges typed and extended diagnostics sparse JSON. Publish only device_latest through Realtime.
- All privileged database functions are service_role-only, fixed search_path, and use atomic transactions. Every user-visible relation has RLS.
- Credentials: random 256-bit bearer tokens, SHA-256 hashes in PostgreSQL, short-lived one-use enrollment, explicit revocation/rotation. Never log tokens.
- Follow the pinned [firmware observability contract](docs/collectors.md#jidu6111-observability-integration); never activate firmware memory-accounting markers, controllers, diagnostic sysctls or counter resets. Runtime state and bounded queues are /tmp only. Reading diagnostic files must use allowlists, size limits and timeouts; never write debugfs settings.
- Tests must distinguish fixture simulation, host measurements and actual-router evidence. Do not claim deployment or device benchmarks without evidence.
- Use docs/implementation-checklist.md and docs/decisions.md for progress and design decisions. Update actual limitations as features are implemented.
- Validation: pnpm test, pnpm typecheck, pnpm build, Python unittest for shell fixtures, PostgreSQL integration harness, and router benchmark on hardware when available.

## Delivery status
Core implementation and Cloudflare deployment are present. Supabase project whpnjrdsksgmtzgvaepx is Free/Mumbai, migrations001–006 applied and Cron verified. Cloudflare account02d66297ae254b05f52ec3795c717da9 hosts router.nicx.me. Backend uses modern SUPABASE_SECRET_KEY via apikey only; legacy fallback is compatibility-only. Workers requires redirect:manual with explicit non-2xx rejection, not redirect:error. Owner Auth user is created and public signup is disabled; the actual JIDU6111 is enrolled and sending real samples. Telegram setup is explicitly deferred by the owner. Release2 packages and the action-feedback dashboard are deployed; real snapshot request/receipt matching is verified. Controlled routing/Wi-Fi impact measurements remain pending. Tests/fixtures must never seed production. See docs/limitations.md and checklist; do not claim the full original definition of done.

Treat docs/deployment-state.json as historical evidence. Verify the installed APK inventory, accepted telemetry, Worker deployment and applied migrations before claiming rollout.
