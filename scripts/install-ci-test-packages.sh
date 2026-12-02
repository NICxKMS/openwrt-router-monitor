#!/bin/bash
set -euo pipefail

missing=()
for package in "$@"; do
  if [[ $(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null) != installed ]]; then
    missing+=("$package")
  fi
done

if (( ${#missing[@]} )); then
  apt_ready="${RUNNER_TEMP:?}/nicx-apt-ready"
  if [[ ! -f $apt_ready ]]; then
    sudo apt-get update
    touch "$apt_ready"
  fi
  sudo apt-get install -y --no-install-recommends "${missing[@]}"
fi
