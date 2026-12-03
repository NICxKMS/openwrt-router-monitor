# V2 security and privacy model

The native router agent is a bounded local observer using verified outbound HTTPS. It does not change networking or driver settings. The browser authenticates with Supabase Auth; a device credential is not a user session.

## Trust boundaries

Use the target project's browser publishable key for owner-scoped reads and an opaque modern backend secret only in the matching Worker environment. Do not expose backend secrets or device credentials in frontend bundles, command arguments, logs or artifacts. Credentials are random and only their hashes belong in database credential records. Privileged operations require the correct role and owner/device binding; credential changes are revision-checked. Do not replace the existing device identity at cutover.

The selected SQL, grants, RLS and exact target readiness must be validated together. Producer identity, actual stored observations and committed receipts are distinct from HTTP health. The ordinary readiness gate refuses missing, extra, stale or mismatched device witnesses. The first cutover has its own reviewed preactivation and post-binding checks; no empty-device bypass.

## Data minimization and recovery

Do not collect DNS query history, browsing domains, credentials, private keys, arbitrary command lines or full configuration. Unsupported or unidentifiable values remain absent. Local opt-ins govern sensitive diagnostic collection. Redaction is defense in depth, not assurance that exported logs contain no private information. Imported telemetry retains original provenance and bounded owner-only access; settings, salts and credentials are excluded.

Use bounded request parsing, typed schema validation, exact allowed origins, owner-scoped reads and rate/retention limits. Resource safeguards are not a provider SLA. Preview must not inherit production secrets, routes or notification scheduling.

For cutover, rotate a fresh credential for the same owner/device and independently verify old credentials cannot authorize V2. Reconcile legacy object deletion obligations before retiring their consumer. Do not infer an object is safe to delete from a failed request. Keep verified offline recovery backups. RAM buffering cannot guarantee capture of a final crash or power failure.

See [release policy](releases.md) for authorization and deferred physical/hosted gates.

Historical V1 design and prior measurements are preserved at Git commit `6af0490758eff5f786550f6dbb7bdbb3aa001006`, path `docs/security.md`. They are regression context, not active V2 operating instructions.
