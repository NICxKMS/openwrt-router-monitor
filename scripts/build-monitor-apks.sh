#!/bin/sh
# Package-only rebuild in a prepared, dedicated OpenWrt APK SDK.
# Runtime dependencies must come from the router's verified compatible feed.
set -eu
[ "$#" -eq 5 ] || { echo "Usage: $0 PREPARED_SDK vMAJOR.MINOR.PATCH[-alpha.N|-beta.N] NEW_OUTPUT_DIRECTORY SIGNING_PRIVATE_KEY SIGNING_PUBLIC_KEY" >&2;exit 2; }
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
tag=$2
version=$(python3 -B "$repo/scripts/release_version.py" --native-package-release "$tag")
sdk=$(CDPATH= cd -- "$1" && pwd -P)
[ -z "$(git -C "$repo" status --porcelain --untracked-files=normal)" ] || { echo "Commit source changes before building a traceable candidate." >&2;exit 1; }
source_commit=$(git -C "$repo" rev-parse HEAD)
apk="$sdk/staging_dir/host/bin/apk"
private_key=$(realpath "$4")
public_key=$(realpath "$5")
[ -x "$apk" ] && [ -f "$sdk/.config" ] && [ -r "$public_key" ] && [ -r "$private_key" ] || {
  echo 'SDK, config and signing key pair must be prepared first.' >&2;exit 1;
}
[ ! -e "$3" ] && [ ! -L "$3" ] || { echo 'Output directory already exists; choose a new path.' >&2;exit 1; }
output_path=$(realpath -m "$3")
case "$output_path" in
  "$repo"|"$repo"/*|"$sdk"|"$sdk"/*) echo 'Build output must be outside the source checkout and SDK.' >&2;exit 1;;
esac
for package in nicx-telemetry luci-app-nicx-telemetry;do
  [ "$(realpath "$sdk/package/$package")" = "$repo/openwrt/$package" ] || {
    echo "SDK package/$package must point to this checkout." >&2;exit 1;
  }
done
# Fail BEFORE creating output or scratch, reading the signer, cleaning cached
# packages, or invoking the SDK. Warm package-only policy: preserve the firmware
# live reserve (1536 MiB) + 512 MiB APK scratch + 8192 free inodes per device.
# Recheck before EACH SDK operation; never skip, fake or auto-clean the guard.
# The check has no cleanup side effects; no signing/trust gate is relaxed.
python3 -B "$repo/scripts/check-build-space.py" "$sdk" "$output_path"
umask 077
mkdir -p "$3"
output=$(CDPATH= cd -- "$3" && pwd -P)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT HUP INT TERM
umask 077
cp "$public_key" "$scratch/public-key.pem"
openssl pkey -in "$private_key" -pubout -outform DER > "$scratch/derived.der"
openssl pkey -pubin -in "$public_key" -outform DER > "$scratch/public.der"
cmp -s "$scratch/derived.der" "$scratch/public.der" || { echo "Signing key pair mismatch" >&2;exit 1; }
target_arch=$(sed -n 's/^CONFIG_TARGET_ARCH_PACKAGES="\([^"]*\)"$/\1/p' "$sdk/.config")
[ "$target_arch" = aarch64_cortex-a53 ] || { echo "Unsupported target architecture: $target_arch" >&2;exit 1; }
for package in nicx-telemetry luci-app-nicx-telemetry;do
  # Direct recipe builds avoid compiling curl, libc, LuCI and other existing
  # dependencies again. The prepared SDK must supply native development files.
  # Preserve LuCI source assets: package-only SDKs may not have jsmin or
  # csstidy, and failed minification can leave empty .js.o/.css.o files.
  for step in clean compile;do
    # Refuse another SDK write if earlier steps consumed reserved headroom.
    python3 -B "$repo/scripts/check-build-space.py" "$sdk" "$output"
    (umask 022; NICX_MONITOR_RELEASE_VERSION="${version%-r1}" make -r -C "$sdk/package/$package" \
      TOPDIR="$sdk" BUILD_SUBDIR="package/$package" BUILD_KEY_APK_SEC="$private_key" BUILD_KEY_APK_PUB="$public_key" CONFIG_SIGN_EACH_PACKAGE=y LUCI_MINIFY_JS=0 LUCI_MINIFY_CSS=0 "$step")
  done
  matches=$(find "$sdk/bin/packages" -type f -name "$package-$version.apk")
  [ "$(printf '%s\n' "$matches" | grep -c .)" -eq 1 ] || { echo "Expected exactly one $package APK" >&2;exit 1; }
  "$apk" --keys-dir "$scratch" verify "$matches"
  "$apk" adbdump "$matches" > "$scratch/metadata"
  expected_arch=noarch
  [ "$package" != nicx-telemetry ] || expected_arch=$target_arch
  grep -Eq "^ +arch: $expected_arch$" "$scratch/metadata" || { echo "Expected $expected_arch APK" >&2;exit 1; }
  if grep -Eq '^[[:space:]]*(- )?name: .*\.(js|css)\.o$' "$scratch/metadata"; then
    echo 'Unexpected LuCI minification scratch artifact in APK.' >&2;exit 1
  fi
  cp "$matches" "$output/"
done
(cd "$output";sha256sum ./*.apk > SHA256SUMS; sha256sum "$scratch/public.der" | cut -d' ' -f1 > SIGNING_KEY_SHA256; printf '%s\n' "$source_commit" > SOURCE_COMMIT)
echo "Verified with the selected public signing key: $output. Confirm router trust before installation."
