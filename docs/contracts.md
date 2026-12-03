# Native V2 wire and database contract

The authoritative contract is the shared [V2 wire schema](../packages/shared/src/v2/wire.ts), [stream registry](../packages/shared/src/v2/streams.ts), Worker handlers and the [selected SQL manifest](../v2/README.md). Do not substitute the V1 batch/sample/config shapes. The next release requires one coordinated protocol/schema 2 runtime.

Observations have explicit stream, producer/boot and observation identities, timestamps/coverage and typed values. Preserve exact supported counters and unknown values. Independent collector cadence and bounded RAM buffering do not imply every stream is sampled at each upload.

Registration binds an active producer; ingestion validates the envelope and owner/device credential boundary. Receipts are authoritative for committed dispositions. Recovery returns an exact committed receipt or fences an uncommitted batch before resealing. Timeouts and HTTP liveness are not commit evidence.

Owner control operations have explicit ownership and revision checks. The V2 cutover does not migrate settings or old credentials. Imported history is separate immutable provenance, not a live observation or a new device. See [database](database.md) and [release policy](releases.md). Numerical bounds and exact payload fields are tested against current source, not copied into a second manually maintained schema.

Historical V1 design and prior measurements are preserved at Git commit `6af0490758eff5f786550f6dbb7bdbb3aa001006`, path `docs/contracts.md`. They are regression context, not active V2 operating instructions.
