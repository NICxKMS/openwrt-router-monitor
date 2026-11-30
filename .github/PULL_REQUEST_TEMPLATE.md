## Change and scope

Problem, concrete behavior change, affected contracts, and intentionally excluded work.

## PR structure

- Base / immediate parent: `main` unless a genuine dependency requires a stack.
- Related or dependent PRs (including other repository), merge/review order:
- Supersedes (if applicable): link old PRs and record old head identities, actual diff/feature/test preservation evidence, and any intentional changes. Retain branches and discussion.
- Explain why this is a separate PR rather than an update to an existing one.

## Verification

Exact tested commit(s), commands and results. List failures, skips, pending CI and untested acceptance gates explicitly. Distinguish fixtures, local tests, built artifacts, hosted services and physical-router evidence.

## Compatibility, rollout and recovery

Agent/API/schema compatibility, migration and rollback order, signed APK/feed identity, Beta/Production isolation, privacy and resource implications.

## Remaining work and maintainer actions

List blockers, required acceptance and decisions. Update this description when the head, scope, dependency or evidence changes. Keep credentials and private telemetry outside Git. Keep draft; no merge, publication, deployment or router changes without explicit maintainer approval.
