# Native V2 dashboard

The target is the private React/TypeScript V2 workspace. The browser uses the approved project's public publishable key and owner session; it never receives the Worker backend secret or router bearer. Configure and build from the exact accepted source for its matching channel. No V1 dashboard feature switch or fallback is supported.

The workspace covers overview, current and historical observations, independent collector coverage, event logs, usage, diagnostics, alerts and credential settings. Missing readings remain unavailable, and partial retained history is not presented as a complete measurement. Imported format-2 history preserves the original logical device and displays retained telemetry separately from current producer state. Bounded reads and export are explicit owner actions; do not infer new observations from imported data.

Use the canonical V2 browser fixtures and isolated immutable historical regression oracles. Current-only component tests and a production build are required before integrated qualification. Historical fixtures are not shipped and cannot prove physical/hosted readiness. Full development-stack qualification remains blocked; do not use transitional startup instructions as a workaround. See [release policy](releases.md) and [limitations](limitations.md).

Historical V1 design and prior measurements are preserved at Git commit `6af0490758eff5f786550f6dbb7bdbb3aa001006`, path `docs/dashboard.md`. They are regression context, not active V2 operating instructions.
