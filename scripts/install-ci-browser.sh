#!/usr/bin/env bash
set -euo pipefail
# On an image that already has every Playwright dependency, avoid APT refresh.
# Otherwise let the pinned Playwright CLI install its complete dependency set.
if ! pnpm exec playwright install-deps --dry-run chromium; then
  pnpm exec playwright install-deps chromium
  pnpm exec playwright install-deps --dry-run chromium
fi
pnpm exec playwright install --only-shell chromium
