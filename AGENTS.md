# Nicx Router Monitor

Scope: this repository. It owns the router monitoring packages and web application. Firmware builds belong to NICxKMS/openwrt-jidu6111. Physical router changes require owner authorization.

## Branch policy

| Branch | Purpose | Lifecycle |
| --- | --- | --- |
| `main` | Protected integration branch for both components. | Permanent. |
| Temporary branches | Pull requests and maintenance from an immutable Stable tag. | Retire after merge or forward-port, once safe. |

- Regular monitoring PRs target `main`. Follow owner-approved local worktree and concurrency instructions when present.
- Stable and Beta are GitHub release channels. An exact release tag identifies both components. Follow [release policy](docs/releases.md) before publishing or deploying.

## Pull request structure and lifecycle

Monitoring owns agent, LuCI, dashboard, API, database and monitoring release tooling. Keep interdependent end-to-end changes together when splitting would make review or testing incomplete. Firmware support belongs in the firmware repository.

### Plan and create
- Read the current Git state, open pull requests (PRs), their actual diffs and dependencies before changing source. Check the repository, worktree, branch and remote head; preserve other agents' uncommitted work.
- Use one cohesive PR for an independently reviewable and testable outcome. Continue the existing PR when fixes, review feedback, tests or documentation belong to its scope. Separate unrelated work; avoid competing PRs and unnecessary fragmentation.
- Target the repository's protected integration branch by default. Use a temporary task branch and isolated worktree unless the owner has specified a shared local workflow. No new PR or remote operation without authorization. Stack PRs only for a real source or build dependency, targeting the immediate parent branch. Keep stacks shallow and document dependency, review and merge order. Cross-repository dependencies are links and compatibility contracts, not Git stacks.
- Open a draft using the repository PR template. Give it a descriptive title, clear scope, base, dependencies, acceptance criteria and known limitations. Keep commits focused and preserve repository ownership boundaries.

### Update, validate and review
- Inspect the current remote head and base before pushing or changing PR metadata. Do not overwrite concurrent work. Use normal fast-forward pushes; no force-push, history rewrite or changes to branch protections without explicit authorization.
- When a parent or base advances, inspect the changes and integrate them as needed. A dependent PR must contain the exact current parent head before combined validation. Preserve both histories; stop and report ambiguous conflicts rather than dropping work.
- Independently verify review findings against actual code and tests. Fix valid defects in the existing PR and add proportionate regression tests. Reply with evidence and resolve a thread only when the fix or reason for dismissal has been verified.
- Update the maintained PR description after material changes to scope, head, base, dependencies, validation or blockers. Record exact tested revisions, commands, results, failures, skips and pending checks. Distinguish fixture tests, built artifacts, hosted verification and physical-device acceptance. Preserve relevant reviewer discussions and automated review sections.

### Consolidate, retarget or close
- Reorganize PRs only when justified and authorized. Record original remote head/base identities and diffs before moving work. Integrate committed work and authorized outstanding edits without overwriting their original worktrees.
- Verify ancestry, changed paths, evolved hunks, features and regression tests for every superseded PR; ancestry alone is not sufficient. Validate the combined candidate. Link successor and predecessor PRs in both directions, explain intentional differences, and close superseded PRs only after verification and authorization. Preserve their branches and discussions until safe retirement is separately authorized.
- Metadata-only reorganization must not modify source trees or branch heads. A base change can alter the displayed diff: check it for omitted or unrelated work and verify the new base and unchanged head after retargeting.

### Approve, merge and follow up
- Keep active work in draft until maintainer-approved readiness. Before requesting or performing a merge, verify the exact remote head and intended base, complete relevant validation, review the final diff, check required CI and review threads, and disclose remaining acceptance gates. Recheck after any source or base change; a stale green check is not approval.
- Merge only with explicit maintainer authorization and according to branch protections. Never bypass required checks. Merge dependencies first. Use a history-preserving merge for a parent with open dependent PRs; squash or rebase only if permitted and all affected dependencies are explicitly reconciled and verified. Do not treat approval of one PR as approval of another, or approval to merge as approval to release, deploy or modify a live device.
- After a merge, verify the remote merge result and integration branch. Inspect each dependent PR: confirm the parent work is integrated, retarget to the appropriate base if necessary, compare the remaining diff and rerun relevant checks. Preserve any needed branches, commits, discussions and recovery assets. Delete branches only with authorization and after confirming no open PR or recovery process needs them.
- At handoff, report current PR links, head/base revisions, draft or merge status, required checks, unresolved reviews, dependencies, blockers and next maintainer actions. Be concise; do not invent completed checks or impose unnecessary process on small changes.

## Local working records

Keep private planning, task allocation, progress logs, handoff notes and agent activity outside tracked Git content. Read and follow any local-only instructions when present. Do not force-add ignored working records or quote them in pull requests. Commit product documentation, source, tests, and tracked repository configuration and guidance; never commit private working records.

## Architecture and conventions
- pnpm workspace; React/Vite dashboard, Hono Worker, shared Zod wire schema, PostgreSQL migrations, BusyBox ash agent and LuCI packages.
- No inbound router access, remote shell, direct database credentials on routers, sample data in production, or disabled TLS checks.
- UTC in storage; display Asia/Kolkata by default. Unsupported values are null/absent with capability explanations.
- Keep common gauges typed and extended diagnostics sparse JSON. Publish only device_latest through Realtime.
- All privileged database functions are service_role-only, fixed search_path, and use atomic transactions. Every user-visible relation has RLS.
- Credentials: random 256-bit bearer tokens, SHA-256 hashes in PostgreSQL, short-lived one-use enrollment, explicit revocation/rotation. Never log tokens.
- Follow the pinned [firmware observability contract](docs/collectors.md#jidu6111-observability-integration); never activate firmware memory-accounting markers, controllers, diagnostic sysctls or counter resets. Runtime state and bounded queues are /tmp only. Reading diagnostic files must use allowlists, size limits and timeouts; never write debugfs settings.
- Tests must distinguish fixture simulation, host measurements and actual-router evidence. Do not claim deployment or device benchmarks without evidence.
- Use docs/implementation-checklist.md and docs/decisions.md for general progress and design decisions. Keep actual limitations synchronized.
- Validation: pnpm test, pnpm typecheck, pnpm build, Python unittest for shell fixtures, PostgreSQL integration harness, and router benchmark on hardware when available.

## Delivery status
Core implementation and Cloudflare deployment are present. Supabase project whpnjrdsksgmtzgvaepx is Free/Mumbai, migrations001–006 applied and Cron verified. Cloudflare account02d66297ae254b05f52ec3795c717da9 hosts router.nicx.me. Backend uses modern SUPABASE_SECRET_KEY via apikey only; legacy fallback is compatibility-only. Workers requires redirect:manual with explicit non-2xx rejection, not redirect:error. Owner Auth user is created and public signup is disabled; the actual JIDU6111 is enrolled and sending real samples. Telegram setup is explicitly deferred by the owner. Release2 packages and the action-feedback dashboard are deployed; real snapshot request/receipt matching is verified. Controlled routing/Wi-Fi impact measurements remain pending. Tests/fixtures must never seed production. See docs/limitations.md and checklist; do not claim the full original definition of done.

Treat docs/deployment-state.json as historical evidence. Verify the installed APK inventory, accepted telemetry, Worker deployment and applied migrations before claiming rollout.
