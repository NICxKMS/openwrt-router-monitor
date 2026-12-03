# V2 database and ownership

The release selects only the seven compact SQL files in [manifest order](../v2/README.md). The selected schema is monitor_v2. Earlier applied migrations and prototype files remain immutable historical evidence; they are not a second active install path.

## Release and migration boundaries

Use a disposable local PostgreSQL 17 fixture for qualification. Do not run historical migration push or smoke instructions against a hosted project. The selected schema identity, exact catalog, grants/RLS, migration ledger, target project and device/owner binding must be verified before approved activation. See [release policy](releases.md).

The first V2 cutover preserves one logical device and owner and all available privacy-permitted retained telemetry. Use the separately reviewed, private local-only import utility, never an application startup migration. Preserve source timestamps, exact counters, historical billing boundaries and provenance; do not import credentials, salts, settings or control state. Imported format-2 history has bounded immutable pages, validated source identity and owner-scoped access. Do not treat imported observations as current producer readiness. Unresolved legacy Storage object/deletion obligations block cutover.

## Current contracts

The authoritative SQL is the selected compact schema. Device credential changes use revision-checked atomic operations, ingestion uses registered producers and independently identified observations, and receipt recovery returns a committed receipt or a fence. A timeout does not prove noncommit. The browser uses authenticated owner-scoped reads; privileged mutations are checked in the Worker and SQL. No browser or router receives a backend secret. See [API](api.md), [wire contract](contracts.md) and [storage architecture](storage-architecture.md).

## Qualification

Run the selected embedded database and native PostgreSQL tests with the frozen dependency graph. Historical tests remain isolated and are not V2 migration qualification. A local pass cannot establish actual hosted configuration, traffic, maintenance, provider resource use or device operation.

Historical V1 design and prior measurements are preserved at Git commit `6af0490758eff5f786550f6dbb7bdbb3aa001006`, path `docs/database.md`. They are regression context, not active V2 operating instructions.
