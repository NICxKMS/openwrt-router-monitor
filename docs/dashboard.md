# Native V2 dashboard

The target is the private React/TypeScript V2 workspace. The browser uses the approved project's public publishable key and owner session; it never receives the Worker backend secret or router bearer. Configure and build from the exact accepted source for its matching channel. No V1 dashboard feature switch or fallback is supported.

The workspace covers overview, current and historical observations, independent collector coverage, event logs, usage, diagnostics, alerts and credential settings. Missing readings remain unavailable, and partial retained history is not presented as a complete measurement. Imported format-2 history preserves the original logical device and displays retained telemetry separately from current producer state. Bounded reads and export are explicit owner actions; do not infer new observations from imported data.

For local development against an authorized disposable V2 fixture only, set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (the modern public publishable key), `VITE_API_URL` (local Worker origin), and `VITE_MONITOR_CHANNEL` (`stable` or `beta` as appropriate). Never use a hosted target for synthetic testing or put backend keys in browser variables. From the repository root after frozen dependency installation:

```sh
pnpm --filter @nicx/dashboard dev
pnpm --filter @nicx/dashboard build
pnpm --filter @nicx/dashboard typecheck
pnpm --filter @nicx/dashboard test
pnpm test:browser
```

The full local launcher remains fenced; these commands are not end-to-end startup proof.

Use the canonical V2 browser fixtures and isolated immutable historical regression oracles. Current-only component tests and a production build are required before integrated qualification. Historical fixtures are not shipped and cannot prove physical/hosted readiness. Full development-stack qualification remains blocked; do not use transitional startup instructions as a workaround. See [release policy](releases.md) and [limitations](limitations.md).

Historical V1 design and prior measurements are preserved at Git commit `6af0490758eff5f786550f6dbb7bdbb3aa001006`, path `docs/dashboard.md`. They are regression context, not active V2 operating instructions.
