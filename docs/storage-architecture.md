# Selected V2 storage architecture

The selected compact schema and [V2 architecture](../v2/README.md) are authoritative. Maintain one PostgreSQL database per release environment. V2 uses typed observations, independently bounded stream identities, current-producer state, deduplicated structural versions, bounded detail blocks, exact traffic ledgers and independently retained rollups. Retention and admission are not a guarantee of actual provider allocation.

Keep exact decimal counters, null/unknown distinctions, source coverage and immutable receipt identity. Historical billing boundaries do not import settings or rewrite byte totals. Fine observation expiry does not imply deletion of coarser retained totals; do not fabricate resolution or combine overlapping measurements.

The format-2 archive preserves available privacy-permitted telemetry and exact provenance of the existing device, with bounded immutable pages. Imported history is not a competing active V1 database schema or producer. Legacy object metadata is not permission to retrieve or delete unverified objects. All legacy storage obligations must be reconciled before cutover.

See [database](database.md), [resource budgets](resource-budgets.md) and [release policy](releases.md). Actual provider usage, sustained maintenance and physical-device resource measurements remain deferred qualification gates.

Historical V1 design and prior measurements are preserved at Git commit `6af0490758eff5f786550f6dbb7bdbb3aa001006`, path `docs/storage-architecture.md`. They are regression context, not active V2 operating instructions.
