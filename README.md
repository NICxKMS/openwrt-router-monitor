# Nicx Router Monitor

Outbound-only OpenWrt monitoring for the JIDU6111 and other compatible routers: a native AArch64 agent with bounded RAM buffering, LuCI configuration, an authenticated Cloudflare Worker, owner-isolated Supabase PostgreSQL and a live React dashboard.

The target release is the coordinated pure V2 Beta, `v2.0.0-beta.1`. The integration branch is under preparation, not an accepted deployment. Existing installed software and hosted data remain unchanged during development. Preserve the existing logical device and retained telemetry with a fresh V2 credential and fresh settings. See [release policy](docs/releases.md) and [acceptance checklist](docs/implementation-checklist.md). Local tests do not establish physical or hosted readiness.

```mermaid
flowchart LR
  subgraph OpenWrt
    P[Native read-only collectors] --> Q[Bounded RAM queue]
    L[Bounded log/event capture] --> Q
    U[Local LuCI + UCI] --> P
  end
  Q -->|Outbound verified HTTPS| W[Hono Cloudflare Worker]
  W -->|One authenticated transaction| DB[(Supabase PostgreSQL)]
  DB -->|RLS-protected reads + latest-state Realtime| D[React dashboard]
  A[Supabase Auth] --> D
  C[Cloud cron] --> DB
  C --> T[Telegram notification queue]
  DB -->|Archive metadata| W
  W -->|Verified bounded pages| H[(Private archive storage)]
  W -->|Owner-scoped imported history| D
```

## Local development

Use Node 24 LTS (CI pins 24.23.0) and pnpm 12.25.1. CI targets Ubuntu 26.04 and PostgreSQL 17 to match Supabase. In WSL Ubuntu:

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm test:database
pnpm test:router
pnpm typecheck
pnpm build
```

Use the selected local V2 schema and synthetic fixtures. The disposable development launcher has selected V2 schema and synthetic seed contracts, but full startup remains unqualified and fenced (DEV-39). Its source/mock tests do not establish end-to-end startup or production readiness. Run the selected PostgreSQL 17 suites with `NICX_PG_BIN=/usr/lib/postgresql/17/bin NICX_PG_SHARE=/usr/share/postgresql/17 pnpm test:v2:postgres` (adjust the paths to the installed PG17 binaries and share directory) and native host regression with `pnpm test:native`. Historical fixture commands are isolated regression oracles, not active installation paths. The final canonical development and browser commands are integration gates; consult the current CI workflow and checklist. Never point test tooling at the hosted project.

PowerShell can run the application commands from a Windows checkout. Native cross-compilation and Linux fixture tests run under WSL/Linux. Use matching firmware SDK and feeds for packages. Actual installation, credential rotation, database migration and release activation require separate authorization.

The monitor has two components. `openwrt/` contains the agent and LuCI recipes. `apps/`, `packages/` and `supabase/` contain the dashboard, Worker, shared protocol and historical SQL; `v2/schema/` contains the selected V2 schema. Both components use the same [release version and channel](docs/releases.md). The [JIDU6111 firmware repo](https://github.com/NICxKMS/openwrt-jidu6111) can independently consume the package recipes at an exact Git commit.

## Features and evidence

- Versioned bounded batches, strict validation, token hashing, one-use enrollment, rotation/revocation, database transaction rate limits and idempotency.
- Current CPU/memory/network metrics with reset-aware deltas, modular sparse detail and optional probes/Wi-Fi/process diagnostics. Unsupported hardware values remain absent and explained.
- Bounded grouped/redacted logs, prioritized RAM queue, immutable upload retries, verified TLS, procd lifecycle, UCI and modern LuCI.
- Supabase Auth/RLS, time-range queries, aggregate history, WAN/USB bandwidth totals, retention/storage accounting, cloud offline/threshold/event alerts and leased Telegram retries.
- Twelve data-bound dashboard sections, desktop/mobile navigation, dark/light modes, timezone preferences, zoomable charts, exports, filtered paginated logs and device management.
- Bounded V2 diagnostics and read-only imported telemetry history with original provenance; no imported settings or old credentials. Legacy storage obligations must be reconciled before cutover.

The exact implemented collectors and limitations are in [collector reference](docs/collectors.md), [compatibility and limits](docs/limitations.md), and [test evidence](docs/verification.md). These are more precise than a blanket claim that every requested statistic exists on every firmware.

## Documentation

| Topic | Reference |
| --- | --- |
| Architecture and decisions | [decisions](docs/decisions.md), [wire contracts](docs/contracts.md) |
| Current platform research | [research and official sources](docs/research.md) |
| Setup and automation | [deployment](docs/deployment.md) |
| Router / SDK / LuCI | [installation and configuration](docs/router.md), [collectors](docs/collectors.md) |
| API and security | [API](docs/api.md), [security and privacy](docs/security.md) |
| Database / RLS / rollups | [database](docs/database.md) |
| Free-tier sizing | [resource budgets](docs/resource-budgets.md) |
| Dashboard | [dashboard](docs/dashboard.md) |
| Operations / backup / upgrade | [operations](docs/operations.md) |
| Tests and measurements | [verification](docs/verification.md), [benchmarks](benchmarks/README.md) |
| Acceptance and remaining work | [checklist](docs/implementation-checklist.md), [limitations](docs/limitations.md) |

No inbound router ports, firewall changes, kernel patches, public database writes, disabled certificate checks or remote shell are needed. New code is MIT licensed; dependencies retain their own licenses.
