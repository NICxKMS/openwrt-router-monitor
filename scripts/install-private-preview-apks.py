#!/usr/bin/env python3
"""Owner-run post-sysupgrade V2 Preview installer. Default is preflight only.

Requires a separately authorized, firmware-trusted APK pair and exact
integration source. Never installs third-party dependencies, resets device
identity, rotates credentials, or reconfigures other router services.
"""
import argparse
import hashlib
import json
import importlib.util
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile

from apk_identity import regular, verify_apk_pair, MAX_ARTIFACT
from release_trust import official_inputs, FIRMWARE_PEM_SHA256
from release_version import ReleaseVersion
from schema_identity import ROOT


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def snapshot_pair(source, destination, tag, commit, apk_bin):
    version = ReleaseVersion.parse(tag)
    version.require_private_alpha_update()
    apk, key, fingerprint = official_inputs(apk_bin)
    if not re.fullmatch(r"[a-f0-9]{40}", commit):
        raise ValueError("Expected exact source SHA")
    for filename, expected in (("SOURCE_COMMIT", commit), ("SIGNING_KEY_SHA256", fingerprint)):
        if regular(source / filename, 256).read_text().strip() != expected:
            raise ValueError("Unapproved source or signing identity")
    packages = {
        f"{name}-{version.apk_version}.apk": {"name": name, "version": version.apk_version, "arch": arch}
        for name, arch in (("nicx-telemetry", "aarch64_cortex-a53"), ("luci-app-nicx-telemetry", "noarch"))
    }
    expected = {}
    for line in regular(source / "SHA256SUMS", 4096).read_text().splitlines():
        match = re.fullmatch(r"([a-f0-9]{64})  (?:\./)?([A-Za-z0-9._+-]+\.apk)", line)
        if not match or match[2] in expected:
            raise ValueError("Invalid package checksums")
        expected[match[2]] = match[1]
    if set(expected) != set(packages):
        raise ValueError("Expected checksums for the exact package pair")
    for name, digest in expected.items():
        path = destination / name
        shutil.copyfile(regular(source / name, MAX_ARTIFACT), path)
        with path.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise ValueError("Package checksum mismatch")
    verify_apk_pair(destination, packages, apk, key, fingerprint, commit)
    return packages, expected


def check_plan(output, names):
    """Allow only installation of the exact two previously absent packages."""
    operations = []
    for line in output.splitlines():
        line = line.strip()
        if not re.match(r"^\([0-9]+/[0-9]+\)", line):
            continue
        match = re.fullmatch(r"\([0-9]+/[0-9]+\) Installing ([A-Za-z0-9.+_-]+) \(([^()]+)\)", line)
        if not match:
            raise ValueError("Unexpected package transaction; no changes applied")
        operations.append((match[1], match[2]))
    if len(operations) != 2 or set(operations) != {(p["name"], p["version"]) for p in names.values()}:
        raise ValueError("Only the matching monitor pair may be installed")


def check_space(report, archive_bytes):
    """Conservative workspace reserves, not a guarantee against concurrent writes."""
    rows = {}
    for line in report.splitlines()[1:]:
        fields = line.split()
        if len(fields) != 6 or fields[-1] not in ("/tmp", "/overlay"):
            raise ValueError("Unrecognized router capacity report")
        mount = fields[-1]
        if mount in rows or not fields[3].isdigit():
            raise ValueError("Ambiguous router capacity report")
        rows[mount] = int(fields[3]) * 1024
    if set(rows) != {"/tmp", "/overlay"}:
        raise ValueError("Required router filesystems unavailable")
    reserve = 16 * 1024 * 1024
    if rows["/tmp"] < reserve + archive_bytes or rows["/overlay"] < reserve + 4 * archive_bytes:
        raise ValueError("Insufficient router /tmp or overlay filesystem headroom")


# Only the current owner-approved same-environment, post-firmware-install
# case is supported. No generic V1 migration or installed-pair upgrade.
PREFLIGHT = r'''
set -eu
test "$(id -u)" = 0
test -f /etc/config/nicx-telemetry && test ! -L /etc/config/nicx-telemetry
test -d /etc/nicx-telemetry && test ! -L /etc/nicx-telemetry
test ! -L /tmp/nicx-telemetry
test -z "$(uci -q changes nicx-telemetry)"
test "$(uci -q get nicx-telemetry.main.protocol_version)" = 2
test "$(uci -q get nicx-telemetry.main.endpoint)" = https://beta.router.nicx.me
uci -q get nicx-telemetry.main.device_id | grep -Eq '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
case "$(uci -q get nicx-telemetry.main.enabled)" in 0|1) ;; *) exit 1;; esac
status=$(ubus call service list '{"name":"nicx-telemetry"}')
if printf '%s\n' "$status" | grep -Eq '"running"[[:space:]]*:[[:space:]]*true'; then exit 1; fi
'''

BACKUP = r'''
set -eu
set -- etc/config/nicx-telemetry etc/nicx-telemetry
if test -d /tmp/nicx-telemetry; then set -- "$@" tmp/nicx-telemetry; fi
tar -C / -cf - "$@"
'''

# Verify backup first on WSL, then disable only the monitor before installation.
# Preserved configuration stays disabled until the owner confirms the binding.
APPLY = r'''
set -eu
umask 077
stage=$1
expected_config=$2
shift 2
cd "$stage"
actual=$(sha256sum /etc/config/nicx-telemetry | cut -d " " -f1)
test "$actual" = "$expected_config"
cp -p /etc/config/nicx-telemetry saved-uci
uci set nicx-telemetry.main.enabled=0
uci set nicx-telemetry.main.autorate_stats_enabled=0
uci set nicx-telemetry.main.adguard_details_enabled=0
uci commit nicx-telemetry
cp -p /etc/config/nicx-telemetry disabled-uci
# Keep retained settings disabled even if APK installation fails.
restore_disabled() {
    if ! cmp -s disabled-uci /etc/config/nicx-telemetry; then
        cp -p disabled-uci /etc/config/nicx-telemetry
    fi
}
trap restore_disabled EXIT
apk --network=no --no-cache --repositories-file /dev/null add "$@"
# An absent package database entry can cause a stock conffile to replace the
# retained one. Restore only the previously verified disabled V2 configuration.
restore_disabled
trap - EXIT
test "$(uci -q get nicx-telemetry.main.enabled)" = 0
test "$(uci -q get nicx-telemetry.main.protocol_version)" = 2
test "$(uci -q get nicx-telemetry.main.endpoint)" = https://beta.router.nicx.me
test -x /etc/init.d/nicx-telemetry
/etc/init.d/nicx-telemetry stop
'''

def install(args):
    gate = load("integration_gate", "check-alpha-integration.py")
    version = ReleaseVersion.parse(args.release_tag)
    version.require_private_alpha_update()
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    gate.qualify(commit, args.ci_run, args.release_tag)
    if not re.fullmatch(r"root@[A-Za-z0-9][A-Za-z0-9.-]*", args.router):
        raise ValueError("Expected root@ROUTER_IP_OR_HOST")
    installer = load("package_installer", "install-packages.py")
    ssh = ["ssh", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=10", args.router]
    remote = installer.remote
    board = remote(ssh, ["cat", "/tmp/sysinfo/board_name"], capture=True, timeout=10).stdout.strip()
    if board != installer.BOARD:
        raise ValueError("Unexpected router model")
    installed = installer.packages(ssh, installer.APK, "installed")
    if any(name in installed for name in ("nicx-telemetry", "luci-app-nicx-telemetry")):
        raise ValueError("This post-sysupgrade installer requires both monitor packages absent")
    identity = installer.router_identity(ssh, board, installed["kernel"]["version"])
    if (not identity.source or not identity.build_id or identity.architecture != "aarch64_cortex-a53"
            or FIRMWARE_PEM_SHA256 not in identity.key_fingerprints):
        raise ValueError("Expected exact canonical firmware identity and trusted firmware key")
    feed = installer.select_feed(identity)
    if feed.profile != "canonical":
        raise ValueError("Expected a verified current firmware feed")
    remote(ssh, ["sh", "-c", PREFLIGHT], timeout=10)
    print(f"Exact installed firmware: {feed.tag}. Retained V2 Beta configuration verified.")
    for name in ("adguardhome", "cake-autorate", "sqm-scripts"):
        print(f"{name}: {'installed' if name in installed else 'not installed'} (unchanged)")
    with tempfile.TemporaryDirectory(prefix="nicx-preview-install-") as temp:
        scratch = Path(temp)
        packages, digests = snapshot_pair(args.packages, scratch, args.release_tag, commit, args.apk_bin)
        archive = scratch / "pair.tar"
        with tarfile.open(archive, "w") as tar:
            for name in packages:
                tar.add(scratch / name, arcname=name, recursive=False)
        check_space(remote(ssh, ["df", "-Pk", "/tmp", "/overlay"], capture=True, timeout=10).stdout, archive.stat().st_size)
        stage = remote(ssh, ["sh", "-c", "umask 077; mktemp -d /tmp/nicx-preview.XXXXXX"],
                       capture=True, timeout=10).stdout.strip()
        if not re.fullmatch(r"/tmp/nicx-preview\.[A-Za-z0-9]+", stage):
            raise ValueError("Unexpected router staging directory")
        try:
            with archive.open("rb") as stream:
                subprocess.run([*ssh, shlex.join(["tar", "-xf", "-", "-C", stage])],
                               stdin=stream, check=True, timeout=60)
            filenames = [stage + "/" + name for name in packages]
            for name in packages:
                actual = remote(ssh, ["sha256sum", stage + "/" + name], capture=True, timeout=15).stdout.split()
                if not actual or actual[0] != digests[name]:
                    raise ValueError("Router package staging checksum mismatch")
            remote(ssh, ["apk", "--network=no", "--repositories-file", "/dev/null", "verify", *filenames], timeout=30)
            plan = remote(ssh, ["apk", "--network=no", "--no-cache", "--repositories-file", "/dev/null",
                               "add", "--simulate", *filenames], capture=True, stderr=subprocess.STDOUT, timeout=45).stdout
            check_plan(plan, packages)
            print(plan.strip())
            if not args.apply:
                print("Preflight passed. No package installation or configuration changes. Use --apply after approval.")
                return
            # Requalify and recheck current configuration immediately before
            # the approved mutation. Backup never prints credential contents.
            gate.qualify(commit, args.ci_run, args.release_tag)
            remote(ssh, ["sh", "-c", PREFLIGHT], timeout=10)
            check_space(remote(ssh, ["df", "-Pk", "/tmp", "/overlay"], capture=True, timeout=10).stdout, archive.stat().st_size)
            current = installer.packages(ssh, installer.APK, "installed")
            if current != installed:
                raise ValueError("Installed package state changed since preflight")
            root = Path.home() / ".local/state"
            root.mkdir(parents=True, exist_ok=True)
            backup = Path(tempfile.mkdtemp(prefix="nicx-preview-backup.", dir=root))
            with (backup / "router-state.tar").open("xb") as output:
                subprocess.run([*ssh, shlex.join(["sh", "-c", BACKUP])], stdout=output, check=True, timeout=60)
            with tarfile.open(backup / "router-state.tar") as tar:
                members = {m.name.rstrip("/") for m in tar}
                if not {"etc/config/nicx-telemetry", "etc/nicx-telemetry"} <= members:
                    raise ValueError("Incomplete private rollback backup")
                config = tar.getmember("etc/config/nicx-telemetry")
                if not config.isfile() or not 0 < config.size <= 65536:
                    raise ValueError("Invalid saved configuration backup")
                with tar.extractfile(config) as stream:
                    config_digest = hashlib.file_digest(stream, "sha256").hexdigest()
            with (backup / "router-state.tar").open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            (backup / "SHA256SUMS").write_text(f"{digest}  router-state.tar\n")
            (backup / "installed-packages.json").write_text(json.dumps(installed, sort_keys=True, indent=2)+"\n")
            print(f"Private retained-state backup (not a full package rollback): {backup}")
            remote(ssh, ["sh", "-c", PREFLIGHT], timeout=10)
            next_plan = remote(ssh, ["apk", "--network=no", "--no-cache", "--repositories-file", "/dev/null",
                                    "add", "--simulate", *filenames], capture=True, stderr=subprocess.STDOUT, timeout=45).stdout
            check_plan(next_plan, packages)
            if next_plan != plan:
                raise ValueError("Package plan changed after backup")
            check_space(remote(ssh, ["df", "-Pk", "/tmp", "/overlay"], capture=True, timeout=10).stdout, archive.stat().st_size)
            remote(ssh, ["sh", "-c", APPLY, "install-preview", stage, config_digest, *filenames], timeout=None)
            current = installer.packages(ssh, installer.APK, "installed")
            for expected in packages.values():
                if current.get(expected["name"], {}).get("version") != expected["version"]:
                    raise ValueError("Installed monitor pair does not match")
            if {k:v for k,v in current.items() if k not in {p["name"] for p in packages.values()}} != installed:
                raise ValueError("Unexpected installed package change; inspect rollback backup")
            print("Matching monitor pair installed, left disabled. Verify original binding and enable monitoring.")
        finally:
            try:
                result = remote(ssh, ["rm", "-rf", "--", stage], check=False, timeout=15)
                if result.returncode:
                    raise RuntimeError("cleanup failed")
            except (OSError, RuntimeError, subprocess.SubprocessError):
                print("Router temporary stage could not be cleaned; inspect it manually.", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("router")
    parser.add_argument("--packages", type=Path, required=True)
    parser.add_argument("--apk-bin", type=Path, required=True)
    parser.add_argument("--release-tag", required=True)
    parser.add_argument("--ci-run", required=True)
    parser.add_argument("--apply", action="store_true", help="Install the verified pair and preserve disabled V2 settings")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        install(args)
    except (OSError, ValueError, RuntimeError, KeyError, subprocess.SubprocessError) as error:
        print("Installation stopped: " + type(error).__name__, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
