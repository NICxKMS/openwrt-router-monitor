# CI verification and performance

The protected-main and coordinated integration workflows run on standard
GitHub-hosted Ubuntu 26.04 runners. Public-repository jobs have four vCPUs
and 16 GB RAM; no paid larger runner is required. CI records actual runner
resources and keeps Node 24.23.0, the pnpm version in package.json, Ubuntu
system Python 3.14 and PostgreSQL 17 explicit.

## Required checks

All execution families run independently on fresh runners. The
`Required repository checks` gate checks every family result; failure,
cancellation, missing results and skipped dependencies are non-success.
Matrix fail-fast is disabled so independent fixture outcomes remain visible.

- Application: tooling contracts, preflight, unit tests, typecheck, build,
  and Preview dry-run.
- Historical database: pinned Worker, embedded database, and agent sample
  cross-stack oracles.
- Router: all discovered cases partitioned across management, V2 lifecycle,
  and remaining V2 fixtures. Local `pnpm test:router` still runs all cases.
- Native: collectors and runtime host shards retain sanitizer checks; local
  `pnpm test:native` and `tests/native/run.sh --target` remain complete.
  The target mode still requires the verified SDK, target development files
  and emulation root. A Linux host pass does not imply OpenWrt target
  acceptance.
- PostgreSQL: the same nine socket-only PG17 fixture scripts run in CI and
  through `pnpm test:v2:postgres`.
- Browser: current desktop and mobile; historical desktop plus historical
  unit tests, historical mobile; all three LuCI browser checks.
  Historical source and dependency locks remain pinned.

## Dependency preparation

The project setup action is shared with release verification and activation.
CI uses frozen pnpm installs and conditional installation of required system
packages. The current pinned Playwright version's Linux dependency dry-run reports missing
packages with a nonzero exit status; the complete dependency installation
is followed by a second dry-run. The Chromium headless shell is used.

The optional CI-only APT archive cache stores at most 128 MiB per dependency
family and key. It holds raw downloaded .deb archives only; it never caches
installed files, repository indexes, signing keys, secrets or database state.
Restored files are checked against freshly authenticated APT package indexes
using exact package/version/architecture, length and SHA-256. Stale or invalid
archives are ignored; an unsuccessful index refresh bypasses the cache.
APT still performs normal installation. Keys include architecture, dependency
inputs and UTC week, with compatible earlier keys as fallback. Cache storage
must remain within the included 10 GB allowance; do not increase the limit.
Do not use this archive cache for release activation.

## Benchmarks

Use actual Actions jobs and step timestamps, not estimated duration alone:
```sh
gh run list --workflow ci.yml --branch beta-integration/v2 --limit 20
gh run view RUN_ID --json status,conclusion,createdAt,updatedAt,jobs
gh api repos/NICxKMS/openwrt-router-monitor/actions/runs/RUN_ID/jobs
```

Record head/base identities, cache hits, runner image and slow steps. Compare
multiple successful cold/warm runs, report median and outliers separately,
and confirm complete coverage and required gate success before claiming a
speedup. Prior V2 successful PR runs had a 9m33s median. The first parallel
benchmark completed in 3m52s; the third in 2m50s. The 18m49s sequential
post-merge run and 10m37s second parallel run were affected by extreme Ubuntu
mirror delays, so these are not controlled cache comparisons.

Release publication and activation remain separately authorized and retain
exact main-source CI, signed artifact validation, environment/database checks,
and deployment smoke tests. CI optimization does not constitute permission
to publish, migrate a database, deploy, or install router packages. Local
SDK packaging remains serial until measured evidence establishes a safe
improvement without concurrent SDK mutation or additional signing risk.
