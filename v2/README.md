# V2 implementation — isolated foundation

This is the isolated foundation retained in draft PR #12, the bottom
layer of the native V2 Beta integration stack targeting beta-integration/v2.
The remaining layers follow in order #17, #11, #16, #18, #19, #20 and #21.
Earlier optimization-only results are historical evidence, not validation
of the current stack. Use GitHub's current base/head revisions and checks
for each layer; only the coherent integration tip is a release candidate.
Do not deploy intermediate layers or apply their experimental schema.

This is the first implemented slice of `docs/v2-final-plan.md`, not the V2
runtime. No current router, Worker, dashboard or migration chain invokes it.

- `packages/shared/src/v2/streams.ts`: proposed Balanced registry for 17
  periodic families and four event classes; pure validated interval/count
  window functions and finite coalesced deadline preview. Per-window slot
  helper advances missed slots, but is not yet a complete runtime scheduler
  across windows, actual collector jobs, or policy revisions. Preview counts
  nominal windows, not HTTP requests, actual bytes or event bursts. Item
  byte limits and per-batch point bounds are provisional, not measured.
- `schema/foundation.sql`: disposable schema experiment with independent
  device/boot/producer/stream identities, typed hot fields, immutable
  readable detail blocks and separate receipt metadata. No exposed Data API
  configuration or real service RPC; roles are tested using PGlite. Owner
  reads use explicit grants and RLS. Core and event identity consistency,
  event offsets, payload validity and accepted-only block creation must be
  enforced in the eventual transaction; table constraints alone are not a
  complete ingestion boundary. Receipt deletion/watermark policy and exact
  ledger overlap prevention are not implemented. No live migrations.
- `pnpm test:v2`: run six stream-policy and five schema tests. This is a
  targeted local test, not an end-to-end native-agent or hosted benchmark.

Next: evaluate a complete mixed-stream schema with realistic block directory,
structural metadata, typed observations, full FK/index footprint and steady
retention. Implement canonical V2 validation, atomic accepted-only admission,
credential/rate limits, fingerprints/receipt replay, independent watermarks,
traffic interval coverage and exact ledger, rollups and owner read contracts.
Only then wire scheduler, router transport, Worker and UI. Verify real
PostgreSQL/Supabase concurrent connections, advisors and exposed-schema
configuration before generating deployable migrations. Preserve V1 until
V2 parity, migration/restore rehearsal and owner-approved Beta validation.
