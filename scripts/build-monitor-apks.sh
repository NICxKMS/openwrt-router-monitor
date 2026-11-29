#!/bin/sh
# Package-only rebuild in a prepared, dedicated OpenWrt APK SDK.
# Runtime dependencies must come from the router's verified compatible feed.
set -eu
[ "$#" -eq 3 ] || { echo "Usage: $0 PREPARED_SDK vMAJOR.MINOR.PATCH[-beta.N] NEW_OUTPUT_DIRECTORY" >&2;exit 2; }
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
sdk=$(CDPATH= cd -- "$1" && pwd -P)
tag=$2
version=$(python3 -B "$repo/scripts/release_version.py" "$tag")
apk="$sdk/staging_dir/host/bin/apk"
[ -x "$apk" ] && [ -f "$sdk/.config" ] && [ -r "$sdk/public-key.pem" ] && [ -r "$sdk/private-key.pem" ] || {
  echo 'SDK, config and SDK signing key pair must be prepared first.' >&2;exit 1;
}
[ ! -e "$3" ] || { echo 'Output directory already exists; choose a new path.' >&2;exit 1; }
for package in nicx-telemetry luci-app-nicx-telemetry;do
  [ "$(realpath "$sdk/package/$package")" = "$repo/openwrt/$package" ] || {
    echo "SDK package/$package must point to this checkout." >&2;exit 1;
  }
done
mkdir -p "$3"
output=$(CDPATH= cd -- "$3" && pwd -P)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT HUP INT TERM
cp "$sdk/public-key.pem" "$scratch/"
for package in nicx-telemetry luci-app-nicx-telemetry;do
  # Direct recipe builds avoid compiling curl, libc, LuCI and other existing
  # dependencies again. Use only for these audited script/asset-only recipes.
  for step in clean compile;do
    NICX_MONITOR_RELEASE_VERSION="${version%-r1}" make -r -C "$sdk/package/$package" \
      TOPDIR="$sdk" BUILD_SUBDIR="package/$package" CONFIG_SIGN_EACH_PACKAGE=y "$step"
  done
  matches=$(find "$sdk/bin/packages" -type f -name "$package-$version.apk")
  [ "$(printf '%s\n' "$matches" | grep -c .)" -eq 1 ] || { echo "Expected exactly one $package APK" >&2;exit 1; }
  "$apk" --keys-dir "$scratch" verify "$matches"
  "$apk" adbdump "$matches" > "$scratch/metadata"
  grep -Eq '^ +arch: noarch$' "$scratch/metadata" || { echo 'Expected noarch APK' >&2;exit 1; }
  cp "$matches" "$output/"
done
(cd "$output";sha256sum ./*.apk > SHA256SUMS)
echo "Verified with the SDK public key only: $output. Confirm this key is trusted by the router before installation."
