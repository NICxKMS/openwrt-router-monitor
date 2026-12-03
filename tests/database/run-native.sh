#!/usr/bin/env bash
# Exact PostgreSQL 17 fixture inventory; each script owns its socket-only cluster.
set -euo pipefail
cd "$(dirname "$0")/../.."
workers=${NICX_TEST_WORKERS:-1}
case "$workers" in 1|2|3|4) ;; *) echo 'Invalid NICX_TEST_WORKERS' >&2; exit 2;; esac
fixtures=(
  tests/database/v2-postgres-races.py
  tests/database/v2-notification-native.py
  tests/database/v2-lifecycle-native.py
  tests/database/v2-history-erase-native.py
  tests/database/v2-history-cache-native.py
  tests/database/v2-daily-usage-native.py
  tests/database/v2-owner-labels-native.py
  tests/database/v2-overview-native.py
  tests/database/v2-release-readiness-native.py
)
printf '%s\0' "${fixtures[@]}" | xargs -0 -n 1 -P "$workers" python3
