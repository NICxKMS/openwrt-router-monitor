#!/usr/bin/env python3
"""Controlled existing-Alpha2 -> 2.1 Alpha1 SAME-BOOT monitoring pair upgrade.

This is an operational owner-only transaction, not first-install, migration,
firmware flashing or a private signing workflow. The default is preflight.
Never force untrusted signatures, install unrelated dependencies, reboot,
change environment/UUID/credentials, or discard a volatile spool. Artifacts
must be signed by the *already installed* firmware trust anchor.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import zlib

from apk_identity import MAX_ARTIFACT, regular, verify_apk_pair
from release_trust import FIRMWARE_DER_SHA256, FIRMWARE_PEM_SHA256, official_inputs
from release_version import ReleaseVersion
from schema_identity import ROOT

OLD_VERSION = "2.0.0_alpha2-r1"
OLD_SOURCE = "a20ec6cdcfa8c1f3648b380747957c12f769efa4"
TARGET_TAG = "v2.1.0-alpha.1"
NEW_VERSION = ReleaseVersion.parse(TARGET_TAG).apk_version
BOARD = "jiorouter,ax6000-jidu6111"
ARCH = "aarch64_cortex-a53"
ORIGIN = "https://beta.router.nicx.me"
NAMES = ("nicx-telemetry", "luci-app-nicx-telemetry")
OPS = re.compile(
    r"\(([1-9][0-9]*)/([1-9][0-9]*)\) (Upgrading|Downgrading) "
    r"([A-Za-z0-9.+_-]+) \(([^()\s]+) -> ([^()\s]+)\)",
    re.ASCII,
)
SHA = re.compile(r"[a-f0-9]{64}", re.ASCII)
COMMIT = re.compile(r"[a-f0-9]{40}", re.ASCII)
STAGE = re.compile(r"/tmp/nicx-alpha-upgrade\.[A-Za-z0-9]+", re.ASCII)
SPOOL_REL = "tmp/nicx-telemetry/native-v2/active/spool"
SPOOL_DIR = "/" + SPOOL_REL
SPOOL_INDEX = SPOOL_DIR + "/spool-state"

def load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

def reject_if_not_private_dir(path: Path) -> None:
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid()
            or stat.S_IMODE(info.st_mode) & 0o077):
        raise ValueError("Unsafe private backup location")

def signed_pair(folder: Path, version: str, source: str, apk, key, fingerprint):
    if not COMMIT.fullmatch(source):
        raise ValueError("Invalid expected source identity")
    manifest = regular(folder / "SOURCE_COMMIT", 256).read_text().strip()
    signer = regular(folder / "SIGNING_KEY_SHA256", 256).read_text().strip()
    if manifest != source or signer != FIRMWARE_DER_SHA256 or fingerprint != FIRMWARE_DER_SHA256:
        raise ValueError("Artifact source/signing fingerprint does not match firmware")
    expected = {
        f"{name}-{version}.apk": {"name": name, "version": version, "arch": arch}
        for name, arch in ((NAMES[0], ARCH), (NAMES[1], "noarch"))
    }
    sums = regular(folder / "SHA256SUMS", 4096).read_text().splitlines()
    declared = {}
    for line in sums:
        m = re.fullmatch(r"([a-f0-9]{64})  (?:\./)?([A-Za-z0-9._+-]+\.apk)", line)
        if not m or m[2] in declared:
            raise ValueError("Invalid or repeated signed APK manifest entry")
        declared[m[2]] = m[1]
    if set(declared) != set(expected):
        raise ValueError("Signed package manifest is not exactly the pair")
    for name in expected:
        f = regular(folder / name, MAX_ARTIFACT)
        with f.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != declared[name]:
                raise ValueError("APK digest differs from manifest")
    verify_apk_pair(folder, expected, apk, key, fingerprint, source)
    return expected, declared

def exact_pair_plan(text: str, old: str, new: str, action: str) -> None:
    if action not in ("Upgrading", "Downgrading"):
        raise ValueError("Unexpected package operation")
    if type(text) is not str or not text or len(text) > 4096:
        raise ValueError("Invalid package upgrade transaction")
    if any(ch != "\n" and not (" " <= ch <= "~") for ch in text):
        raise ValueError("Unexpected control character in native APK plan")
    lines = text.split("\n")
    if lines[-1] == "":
        lines.pop()
    # APK3 emits a final installed-size summary even for a successful offline
    # exact two-package transaction. A summary is not another package action.
    if len(lines) == 3:
        if re.fullmatch(
                r"OK: (?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,2})? "
                r"(?:KiB|MiB|GiB) in [1-9][0-9]{0,7} packages", lines[2]) is None:
            raise ValueError("Unexpected APK post-transaction output")
        lines.pop()
    if len(lines) != 2:
        raise ValueError("APK must upgrade the two monitor packages and nothing else")
    found = set()
    for n, line in enumerate(lines, 1):
        m = OPS.fullmatch(line)
        if not m or m[1] != str(n) or m[2] != "2":
            raise ValueError("Unexpected APK operation/order")
        name, was, will = m.group(4, 5, 6)
        if m[3] != action or name not in NAMES or name in found or was != old or will != new:
            raise ValueError("Unexpected package or version in native APK plan")
        found.add(name)
    if found != set(NAMES):
        raise ValueError("Missing exact matching package pair")

def check_spool_backup(archive: Path) -> tuple[int, str, str]:
    """Check an owner-private *frozen* state backup; never print its contents."""
    if archive.lstat().st_mode & 0o077:
        raise ValueError("Private backup is accessible to other users")
    with tarfile.open(archive, "r:") as tar:
        names = set()
        spool = None
        config = None
        payloads = {}
        spool_dir = SPOOL_REL + "/"
        for member in tar:
            name = member.name.removeprefix("./").rstrip("/")
            if (name.startswith("/") or ".." in name.split("/")
                    or not (name in ("etc/config/nicx-telemetry", "etc/nicx-telemetry", "tmp/nicx-telemetry")
                            or name.startswith("etc/nicx-telemetry/")
                            or name.startswith("tmp/nicx-telemetry/"))
                    or name in names or not (member.isfile() or member.isdir())
                    or member.issym() or member.islnk()):
                raise ValueError("Unexpected/symlinked private backup content")
            names.add(name)
            if name == "etc/config/nicx-telemetry":
                if not member.isfile() or not 0 < member.size <= 65536:
                    raise ValueError("Invalid backed-up UCI configuration")
                config = tar.extractfile(member).read()
            if name.startswith(spool_dir):
                basename = name[len(spool_dir):]
                if (not basename or "/" in basename or not member.isfile()
                        or member.mode & 0o777 != 0o600 or member.uid != 0
                        or not (basename in ("spool-state", "spool.lock")
                                or re.fullmatch(r"i[0-9]{2}-[0-9]{16}", basename))
                        or member.size < 0 or member.size > 512 * 1024
                        or len(payloads) >= 136):
                    raise ValueError("Unexpected private spool file/type/mode")
                body = tar.extractfile(member).read()
                if len(body) != member.size:
                    raise ValueError("Truncated private spool file")
                payloads[basename] = body
                if basename == "spool-state":
                    if member.size != 12064:
                        raise ValueError("Unexpected volatile queue index format")
                    spool = body
        if ("etc/config/nicx-telemetry" not in names
                or spool_dir + "spool-state" not in names
                or spool_dir + "spool.lock" not in names):
            raise ValueError("No complete retained config/queue state backup")
    if len(spool) != 12064 or zlib.crc32(spool[:12060]) != struct.unpack("<I", spool[12060:])[0]:
        raise ValueError("Frozen volatile queue index CRC failed")
    if spool[:8] != b"NICXSPL\x03":
        raise ValueError("Unexpected V3 spool magic/version")
    uuid_re = re.compile(rb"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", re.ASCII)
    device, boot, producer = (spool[i:i + 36] for i in (8, 44, 80))
    if any(uuid_re.fullmatch(v) is None for v in (device, boot, producer)):
        raise ValueError("Invalid V3 spool identity encoding")
    lines = re.findall(rb"(?m)^[ \t]*option[ \t]+device_id[ \t]+(['\"])([a-f0-9-]{36})\1[ \t]*$", config)
    if len(lines) != 1 or uuid_re.fullmatch(lines[0][1]) is None or lines[0][1] != device:
        raise ValueError("Frozen V3 spool does not match retained original device identity")
    count, pending, length = struct.unpack_from("<QQQ", spool, 188)
    if count > 128 or pending != 0 or length != 0:
        raise ValueError("In-flight batch or impossible queue index: cannot upgrade safely")
    # Exact V3 on-disk index layout: 128 serialized 10x-u64 rows immediately
    # before its final u32 CRC. Validate each queued payload's own length/CRC;
    # merely preserving the index SHA cannot establish retained observations.
    expected = {"spool-state", "spool.lock"}
    if payloads.get("spool.lock") != b"":
        raise ValueError("Volatile queue lock must be empty")
    for i in range(count):
        code, seq, _revision, _source, _due, size, _cost, check, _alloc, _flags = struct.unpack_from(
            "<10Q", spool, 12064 - 4 - 128 * 80 + i * 80)
        if not (1 <= code <= 21 and 0 < seq <= 9007199254740991
                and 0 < size <= 512 * 1024 and check <= 0xffffffff):
            raise ValueError("Invalid V3 queued item metadata")
        basename = f"i{code:02}-{seq:016}"
        expected.add(basename)
        body = payloads.get(basename)
        if body is None or len(body) != size or zlib.crc32(body) != check:
            raise ValueError("Missing or corrupted queued observation payload")
    if set(payloads) != expected:
        raise ValueError("Unindexed, missing or orphaned private spool files")
    # BusyBox sha256sum format, filenames sorted in C locale. The physical
    # router computes the same single SHA without exporting any filenames or
    # contents, allowing pre/post package checks against all retained files.
    lines = b"".join(
        hashlib.sha256(payloads[name]).hexdigest().encode("ascii")
        + b"  " + name.encode("ascii") + b"\n"
        for name in sorted(payloads)
    )
    return count, hashlib.sha256(spool).hexdigest(), hashlib.sha256(lines).hexdigest()

def shell_remote(remote, ssh, argv, *, timeout=15, raw=False):
    stdout = remote(ssh, argv, capture=True, timeout=timeout).stdout
    return stdout if raw else stdout.strip()

def check_runtime_prerequisites(remote, ssh, installed, installer):
    board = shell_remote(remote, ssh, ["cat", "/tmp/sysinfo/board_name"])
    if board != BOARD:
        raise ValueError("Unexpected physical router model")
    for n in NAMES:
        if installed.get(n, {}).get("version") != OLD_VERSION:
            raise ValueError("Expected exact installed Alpha2 native+LuCI pair")
    if not installed.get("kernel"):
        raise ValueError("Installed firmware kernel identity unavailable")
    identity = installer.router_identity(ssh, board, installed["kernel"]["version"])
    if (identity.architecture != ARCH or not identity.source or not identity.build_id
            or FIRMWARE_PEM_SHA256 not in identity.key_fingerprints):
        raise ValueError("Firmware ABI or pinned signer identity mismatch")
    # Report no secret fields; require immutable V2 + Beta environment.
    preflight = r'''set -eu
test "$(id -u)" = 0
test -f /etc/config/nicx-telemetry && test ! -L /etc/config/nicx-telemetry
test -d /etc/nicx-telemetry && test ! -L /etc/nicx-telemetry
test -d /tmp/nicx-telemetry && test ! -L /tmp/nicx-telemetry
test -d /tmp/nicx-telemetry/native-v2/active/spool && test ! -L /tmp/nicx-telemetry/native-v2/active/spool
test -f /tmp/nicx-telemetry/native-v2/active/spool/spool-state && test ! -L /tmp/nicx-telemetry/native-v2/active/spool/spool-state
test "$(wc -c </tmp/nicx-telemetry/native-v2/active/spool/spool-state)" = 12064
test -z "$(uci -q changes nicx-telemetry)"
test "$(uci -q get nicx-telemetry.main.protocol_version)" = 2
test "$(uci -q get nicx-telemetry.main.endpoint)" = https://beta.router.nicx.me
uci -q get nicx-telemetry.main.device_id | grep -Eq '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
case "$(uci -q get nicx-telemetry.main.enabled)" in 0|1) ;; *) exit 1;; esac
# BusyBox find does not implement -quit. The find exit status MUST be
# checked, not swallowed by a zero-length command substitution on failure.
links=$(find /etc/nicx-telemetry /tmp/nicx-telemetry -type l -print 2>/dev/null) || exit 1
test -z "$links"
printf 'SAFE\n'
'''
    if shell_remote(remote, ssh, ["sh", "-c", preflight]) != "SAFE":
        raise ValueError("Incomplete private router preflight")
    return identity

def strict_apk_router_command(paths: tuple[str, str], *, mode: str, simulate=False):
    # Do not let even a correctly named signed APK from another stage/mode
    # enter a transaction. Both names/versions/order must belong to one
    # verified private stage and the same target/rollback direction.
    if mode not in ("target", "rollback") or len(paths) != 2:
        raise ValueError("Unexpected router APK transaction mode")
    version = NEW_VERSION if mode == "target" else OLD_VERSION
    prefix = re.fullmatch(r"(/tmp/nicx-alpha-upgrade\.[A-Za-z0-9]+)/" + mode + r"/nicx-telemetry-" + re.escape(version) + r"\.apk", paths[0])
    if not prefix:
        raise ValueError("Unexpected router APK native source")
    stage = prefix[1]
    expected = tuple(f"{stage}/{mode}/{name}-{version}.apk" for name in NAMES)
    if tuple(paths) != expected:
        raise ValueError("Unexpected router APK path, pair or ordering")
    return ["apk", "--network=no", "--no-cache", "--repositories-file", "/dev/null",
            "add", "--force-non-repository", *(["--simulate"] if simulate else []), *paths]

def archive_four_pairs(old: Path, new: Path, old_ver: str, new_ver: str, output: Path):
    with tarfile.open(output, "w") as tar:
        for root, version, prefix in ((old, old_ver, "rollback"), (new, new_ver, "target")):
            for name in NAMES:
                path = regular(root / f"{name}-{version}.apk", MAX_ARTIFACT)
                tar.add(path, arcname=f"{prefix}/{path.name}", recursive=False)

def current_spool_fingerprint(remote, ssh):
    # Hash every regular private file in the actual native V2 spool directory,
    # not just the index. No queued payload or filename is returned over SSH.
    # Source is BusyBox ash: shell glob is sorted under C locale, and each
    # digest command is checked before the final aggregate SHA is returned.
    script = r'''set -eu
LC_ALL=C; export LC_ALL
cd /tmp/nicx-telemetry/native-v2/active/spool
test -f spool-state && test ! -L spool-state
test "$(stat -c '%u:%a' .)" = '0:700'
for hidden in .[!.]* ..?*; do
  if [ -e "$hidden" ]; then exit 1; fi
done
hashes=""
for f in *; do
  case "$f" in
    spool-state|spool.lock|i[0-9][0-9]-[0-9]*) ;;
    *) exit 1 ;;
  esac
  test -f "$f" && test ! -L "$f"
  test "$(stat -c '%u:%a:%h' "$f")" = '0:600:1'
  h=$(sha256sum "$f")
  hashes="${hashes}${h}
"
done
printf '%s' "$hashes" | sha256sum
'''
    result = shell_remote(remote, ssh, ["sh", "-c", script])
    match = re.fullmatch(r"([a-f0-9]{64})[ \t]+-", result)
    if match is None:
        raise ValueError("Private spool manifest fingerprint not verified")
    return match[1]

def verify_versions(installer, ssh, old_map, version):
    now = installer.packages(ssh, installer.APK, "installed")
    if {n:now.get(n, {}).get("version") for n in NAMES} != {n:version for n in NAMES}:
        raise ValueError("Installed paired versions not confirmed")
    if {k:v for k,v in now.items() if k not in NAMES} != {k:v for k,v in old_map.items() if k not in NAMES}:
        raise ValueError("Unrelated installed package inventory changed")

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--router", required=True, help="Existing root@router with pinned SSH host key")
    ap.add_argument("--new-artifacts", required=True, type=Path)
    ap.add_argument("--old-rollback-artifacts", required=True, type=Path)
    ap.add_argument("--source-commit", required=True)
    ap.add_argument("--ci-run", required=True, help="Canonical decimal GitHub Actions run ID")
    ap.add_argument("--apk-bin", required=True, type=Path)
    ap.add_argument("--apply", action="store_true", help="Authorized same-boot upgrade, never test-key")
    args = ap.parse_args()
    if not re.fullmatch(r"root@[A-Za-z0-9][A-Za-z0-9.-]*", args.router):
        raise ValueError("Strict known-host root SSH target required")
    if (not COMMIT.fullmatch(args.source_commit)
            or not re.fullmatch(r"[1-9][0-9]{0,19}", args.ci_run)):
        raise ValueError("Missing exact successful source CI identity")
    # Current integration gate must explicitly recognize the new 2.1 private
    # Alpha series. A failed gate cannot be overridden with a flag.
    gate = load("alpha_integration_gate", "check-alpha-integration.py")
    gate.qualify(args.source_commit, args.ci_run, TARGET_TAG)
    apk, public_key, fingerprint = official_inputs(args.apk_bin)
    new_pairs, new_digests = signed_pair(args.new_artifacts, NEW_VERSION, args.source_commit,
                                          apk, public_key, fingerprint)
    old_pairs, old_digests = signed_pair(args.old_rollback_artifacts, OLD_VERSION, OLD_SOURCE,
                                          apk, public_key, fingerprint)
    installer = load("router_package_installer", "install-packages.py")
    ssh = ["ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
           "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=10", args.router]
    remote = installer.remote
    installed = installer.packages(ssh, installer.APK, "installed")
    check_runtime_prerequisites(remote, ssh, installed, installer)
    print("Exact firmware trust, artifact identities and installed Alpha2 prerequisites verified.")
    with tempfile.TemporaryDirectory(prefix="nicx-pair-local-") as tmp:
        archive = Path(tmp) / "both-pairs.tar"
        archive_four_pairs(args.old_rollback_artifacts, args.new_artifacts,
                           OLD_VERSION, NEW_VERSION, archive)
        first = load("first_install", "install-private-preview-apks.py")
        first.check_space(shell_remote(remote, ssh, ["df", "-Pk", "/tmp", "/overlay"]), archive.stat().st_size)
        stage = shell_remote(remote, ssh, ["sh", "-c", "umask 077; mktemp -d /tmp/nicx-alpha-upgrade.XXXXXX"])
        if not STAGE.fullmatch(stage):
            raise ValueError("Unsafe router package staging directory")
        mutation_started = False
        backed_up = False
        apk_attempted = False
        completed = False
        lock_held = False
        try:
            # Preserve four independently verified signed APKs on same-boot /tmp.
            with archive.open("rb") as stream:
                subprocess.run([*ssh, "tar", "-xf", "-", "-C", stage],
                               stdin=stream, check=True, timeout=60)
            new_paths = tuple(f"{stage}/target/{n}-{NEW_VERSION}.apk" for n in NAMES)
            old_paths = tuple(f"{stage}/rollback/{n}-{OLD_VERSION}.apk" for n in NAMES)
            # Staging archive includes directories; tar must not create links.
            for n, expected in (*new_digests.items(), *old_digests.items()):
                path = f"{stage}/{'target' if n in new_digests else 'rollback'}/{n}"
                actual = shell_remote(remote, ssh, ["sha256sum", path]).split()
                if len(actual) != 2 or actual[0] != expected:
                    raise ValueError("Router staging digest mismatch")
            for pair in (new_paths, old_paths):
                shell_remote(remote, ssh, ["apk", "--network=no", "verify", *pair])
            plan = shell_remote(remote, ssh, strict_apk_router_command(new_paths, mode="target", simulate=True), raw=True)
            exact_pair_plan(plan, OLD_VERSION, NEW_VERSION, "Upgrading")
            print("Native APK --simulate confirms ONLY the two required paired upgrades.")
            if not args.apply:
                print("Trusted pair and native solver preflight completed; no service, UCI or queue modification.")
                return
            was_enabled = shell_remote(remote, ssh, ["uci", "-q", "get", "nicx-telemetry.main.enabled"])
            if was_enabled not in ("0", "1"):
                raise ValueError("Original monitoring enable state unknown")
            backup_root = Path.home()/".local/state/nicx-monitor-alpha-upgrade"
            backup_root.mkdir(mode=0o700, parents=True, exist_ok=True)
            reject_if_not_private_dir(backup_root)
            backup = Path(tempfile.mkdtemp(prefix="sameboot.", dir=backup_root))
            original_config = backup/"original-config.tar"
            frozen = backup/"frozen-private-state.tar"
            def save_private(cmd, dest):
                fd = os.open(dest, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                with os.fdopen(fd,"wb") as out:
                    subprocess.run([*ssh, *cmd], stdout=out, check=True, timeout=60)
            save_private(["tar","-C","/","-cf","-","etc/config/nicx-telemetry"], original_config)
            # Single updater lock: package scripts can use the APK's native
            # process lock, but no second monitor migration may proceed.
            shell_remote(remote, ssh, ["sh", "-c", "umask 077; mkdir /tmp/nicx-alpha-upgrade.lock"])
            lock_held = True
            # Private backup is retained even after success for safe recovery.
            mutation_started = True
            disable = r'''set -eu
test -z "$(uci -q changes nicx-telemetry)"
uci set nicx-telemetry.main.enabled=0
uci commit nicx-telemetry
/etc/init.d/nicx-telemetry stop
test -z "$(pidof nicx-daemon || true)"
'''
            shell_remote(remote, ssh, ["sh", "-c", disable], timeout=45)
            save_private(["tar","-C","/","-cf","-","etc/config/nicx-telemetry",
                          "etc/nicx-telemetry","tmp/nicx-telemetry"], frozen)
            count, stable_spool, stable_manifest = check_spool_backup(frozen)
            if current_spool_fingerprint(remote, ssh) != stable_manifest:
                raise ValueError("Spool changed during verified private backup; aborting")
            backed_up = True
            print(f"Private same-boot backup verified; {count} retained observations; no pending batch.")
            # Upgrade with source, file signatures and strict exact solver already verified.
            apk_attempted = True
            shell_remote(remote, ssh, strict_apk_router_command(new_paths, mode="target"), timeout=120)
            verify_versions(installer, ssh, installed, NEW_VERSION)
            stopped = shell_remote(remote, ssh, ["sh", "-c", "set -eu; test $(uci -q get nicx-telemetry.main.enabled) = 0; test -z \"$(pidof nicx-daemon || true)\"; printf SAFE"])
            if stopped != "SAFE":
                raise ValueError("Package hooks unexpectedly started native telemetry")
            if current_spool_fingerprint(remote, ssh) != stable_manifest:
                raise ValueError("Post-install volatile queue mismatch; keep stopped for manual recovery")
            # Never let package hooks silently reset bound identity/configuration.
            # The original config is privately copied from local backup below.
            with original_config.open("rb") as stream:
                subprocess.run([*ssh, "tar", "-xf", "-", "-C", "/"],
                               stdin=stream, check=True, timeout=45)
            shell_remote(remote, ssh, ["sh", "-c", "/etc/init.d/nicx-telemetry start"], timeout=30)
            daemon_pids = shell_remote(remote, ssh, ["sh", "-c", "(pidof nicx-daemon || true) | wc -w"])
            if daemon_pids != ("1" if was_enabled == "1" else "0"):
                raise ValueError("Expected post-upgrade native daemon state not confirmed")
            completed = True
            print("Installed exact signed pair, restored original configuration, and verified expected daemon count.")
            print("Private rollback backup retained locally; verify owner receipt and source runtime before declaring delivery success.")
        except Exception:
            # An uncertain error is never interpreted as successful upgrade.
            # Rollback is permitted only with a frozen backup, exact old signed
            # APKs and the unchanged V3 queue identity. Never restore old queue
            # bytes over a changed live spool or reboot.
            if mutation_started and not backed_up:
                # Before any APK write, restore old config and old runtime.
                try:
                    verify_versions(installer, ssh, installed, OLD_VERSION)
                    with original_config.open("rb") as stream:
                        subprocess.run([*ssh, "tar", "-xf", "-", "-C", "/"],
                                       stdin=stream, check=True, timeout=45)
                    shell_remote(remote, ssh, ["sh", "-c", "/etc/init.d/nicx-telemetry start"], timeout=30)
                    print("No package transaction occurred; original configuration/service restored.")
                except Exception:
                    print("Pre-upgrade recovery unconfirmed; preserve staged artifacts and private backup.", file=sys.stderr)
            if mutation_started and backed_up and not apk_attempted:
                try:
                    verify_versions(installer, ssh, installed, OLD_VERSION)
                    if current_spool_fingerprint(remote, ssh) != stable_manifest:
                        raise ValueError("Spool changed during pre-APK step")
                    with original_config.open("rb") as stream:
                        subprocess.run([*ssh, "tar", "-xf", "-", "-C", "/"],
                                       stdin=stream, check=True, timeout=45)
                    shell_remote(remote, ssh, ["sh", "-c", "/etc/init.d/nicx-telemetry start"], timeout=30)
                    if shell_remote(remote, ssh, ["sh", "-c", "(pidof nicx-daemon || true) | wc -w"]) != ("1" if was_enabled == "1" else "0"):
                        raise ValueError("Prior daemon state not restored")
                    print("No APK attempted; prior Alpha2 state recovered.")
                except Exception:
                    print("Uncertain pre-APK recovery; preserve stopped service and private backup.", file=sys.stderr)
            if mutation_started and backed_up and apk_attempted:
                try:
                    shell_remote(remote, ssh, ["sh", "-c",
                       'set -eu; uci set nicx-telemetry.main.enabled=0; uci commit nicx-telemetry; /etc/init.d/nicx-telemetry stop; test -z "$(pidof nicx-daemon || true)"'], timeout=45)
                    if current_spool_fingerprint(remote, ssh) != stable_manifest:
                        raise ValueError("Spool changed; cannot auto-rollback without review")
                    rollback_plan = shell_remote(remote, ssh, strict_apk_router_command(old_paths, mode="rollback", simulate=True), raw=True)
                    exact_pair_plan(rollback_plan, NEW_VERSION, OLD_VERSION, "Downgrading")
                    shell_remote(remote, ssh, strict_apk_router_command(old_paths, mode="rollback"), timeout=120)
                    verify_versions(installer, ssh, installed, OLD_VERSION)
                    if current_spool_fingerprint(remote, ssh) != stable_manifest:
                        raise ValueError("Spool changed during rollback; leave service stopped")
                    with original_config.open("rb") as stream:
                        subprocess.run([*ssh, "tar", "-xf", "-", "-C", "/"],
                                       stdin=stream, check=True, timeout=45)
                    shell_remote(remote, ssh, ["sh", "-c", "/etc/init.d/nicx-telemetry start"], timeout=30)
                    if shell_remote(remote, ssh, ["sh", "-c", "(pidof nicx-daemon || true) | wc -w"]) != ("1" if was_enabled == "1" else "0"):
                        raise ValueError("Rollback daemon state not restored")
                    print("Original signed Alpha2 pair and previous daemon state restored; volatile queue retained.")
                except Exception:
                    print("Automatic rollback unavailable; service must remain stopped; retain private backup and staged old APK pair.", file=sys.stderr)
            raise
        finally:
            # Never remove the only staged recovery artifacts after an
            # ambiguous or failed transaction; the owner may need them.
            if completed or not mutation_started:
                shell_remote(remote, ssh, ["rm", "-rf", "--", stage], timeout=20)
            if lock_held and (completed or not mutation_started):
                shell_remote(remote, ssh, ["rmdir", "/tmp/nicx-alpha-upgrade.lock"], timeout=10)

if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError, tarfile.TarError) as exc:
        # Error summaries must never include credentials, queue contents or
        # arbitrary ssh stdout/stderr.
        print("Alpha2 -> Alpha1 sameboot upgrade stopped: verification or transaction failed.", file=sys.stderr)
        sys.exit(1)
