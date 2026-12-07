#!/usr/bin/env bash
# Build the exact versioned, signed release assets locally, then optionally create a GitHub draft.
set -euo pipefail
if [[ $# != 5 && $# != 6 ]]; then
  echo "Usage: $0 TAG PINNED_FIRMWARE_SDK NEW_OUTPUT_DIR SIGNING_PRIVATE_KEY SIGNING_PUBLIC_KEY [--draft]" >&2
  exit 2
fi
tag=$1
sdk=$2
output=$(realpath -m "$3")
private=$4
public=$5
[[ $# == 5 || $6 == --draft ]]
cd "$(dirname "$0")/.."
python3 -B scripts/release_version.py --official-release "$tag"
commit=$(git rev-parse HEAD)
[[ -z "$(git status --porcelain)" ]]
channel=$(python3 -B scripts/release_version.py --official-release --channel "$tag")
deployment_channel=$(python3 -B scripts/release_version.py --official-release --deployment-channel "$tag")
repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
[[ "$repo" == NICxKMS/openwrt-router-monitor ]]
git fetch origin main
git merge-base --is-ancestor "$commit" origin/main
checks=$(gh api "repos/$repo/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=$commit&status=success" --jq '.workflow_runs[] | select(.conclusion=="success") | .id')
[[ -n "$checks" ]] || { echo 'Exact main commit must pass repository CI.' >&2; exit 1; }
python3 -B scripts/release_source.py --source-commit "$commit" --release-tag "$tag" >/dev/null
[[ "$output" != "$(pwd -P)"/* ]] || { echo 'Build outside the checkout.' >&2; exit 1; }
: "${VITE_SUPABASE_ANON_KEY:?Set the target project browser publishable key}"
[[ "$VITE_SUPABASE_ANON_KEY" =~ ^sb_publishable_[A-Za-z0-9_-]+$ ]]
# Check independently pinned public identity and runner before trusted build.
python3 -B scripts/release_trust.py --check-public-key "$public"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
python3 -B scripts/release_trust.py "$scratch/apk.static"
# Build both APKs from the clean checkout; the SDK recipe links must point here.
sh scripts/build-monitor-apks.sh "$sdk" "$tag" "$output" "$private" "$public"
python3 -B scripts/monitor-bundle.py build "$output/monitor-bundle.tar.gz" --source-commit "$commit" --channel "$channel" --release-tag "$tag"
python3 -B scripts/schema_identity.py --source-commit "$commit" > "$output/SCHEMA_IDENTITY.json"
(cd "$output"; sha256sum ./*.apk monitor-bundle.tar.gz SOURCE_COMMIT SIGNING_KEY_SHA256 SCHEMA_IDENTITY.json > SHA256SUMS; sha256sum -c SHA256SUMS)
test "$(python3 -B scripts/release-deploy.py --prepared "$tag" "$output" "$commit" --apk-bin "$scratch/apk.static")" = "$deployment_channel"
echo "Release assets verified: $output"
if [[ $# == 6 ]]; then
  # Use the authenticated operator, not GITHUB_TOKEN, so publication triggers artifact verification.
  flags=()
  if [[ "$deployment_channel" == beta ]]; then flags+=(--prerelease); fi
  gh release create "$tag" --repo "$repo" --target "$commit" --draft "${flags[@]}" --title "$tag" --generate-notes "$output"/*.apk "$output"/{monitor-bundle.tar.gz,SOURCE_COMMIT,SIGNING_KEY_SHA256,SCHEMA_IDENTITY.json,SHA256SUMS}
  echo "Review the draft before publication. Publication verifies artifacts only; activation is separately authorized."
fi
