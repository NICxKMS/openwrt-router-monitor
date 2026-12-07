#!/bin/sh
# Firmware-native, dependency-aware supplement builder for the monitor APK pair.
# This adapter is deliberately NOT a direct make-in-SDK recipe build.
set -eu
[ "$#" -eq 5 ] || {
  echo "Usage: $0 PINNED_FIRMWARE_SDK vMAJOR.MINOR.PATCH[-alpha.N|-beta.N] NEW_OUTPUT_DIRECTORY SIGNING_PRIVATE_KEY SIGNING_PUBLIC_KEY" >&2
  exit 2
}
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
# Invalid release identities must fail BEFORE inspecting SDKs or keys.
python3 -B "$repo/scripts/release_version.py" --native-package-release "$2" >/dev/null
[ -f "$1/identity.json" ] && [ -f "$4" ] && [ -f "$5" ] || {
  echo "SDK, config and signing key pair must be prepared first." >&2
  exit 1
}
# Python adapter enforces clean source, exact firmware SDK identity, protected
# disk/inode headroom, pinned apk3+signer, only native+LuCI packages, trusted
# firmware signed feed, and atomic SOURCE_COMMIT/SHA256SUMS markers.
# It calls the official firmware repository's package_build.py --exact-base
# only. No direct make/clean, no fallback, no package or router installation.
exec python3 -B "$repo/scripts/build-monitor-apks.py" "$@"
