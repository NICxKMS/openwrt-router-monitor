#!/usr/bin/env bash
# Same ordered PostgreSQL 17 fixture inventory for CI and local use.
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 tests/database/v2-postgres-races.py
python3 tests/database/v2-notification-native.py
python3 tests/database/v2-lifecycle-native.py
python3 tests/database/v2-history-erase-native.py
python3 tests/database/v2-history-cache-native.py
python3 tests/database/v2-daily-usage-native.py
python3 tests/database/v2-owner-labels-native.py
python3 tests/database/v2-overview-native.py
python3 tests/database/v2-release-readiness-native.py
