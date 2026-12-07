#!/usr/bin/env python3
"""Read-only JIDU firmware/source and optional-package eligibility snapshot.

For a separately authorized, already known SSH host ONLY. This makes no router
writes, runs no installers, stores no credentials and never prints raw ubus,
full package inventory, file paths from the trust store, hostname, IP, UUID,
tokens, private metadata or SSH stderr. Host key MUST already be trusted.

Synthetic tests: python3 -m unittest scripts.tests.test_router_readonly_qualification
Manual usage after owner authorizes host: python3 scripts/router-readonly-qualification.py --router 192.168.1.1
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import os
import re
import selectors
import shlex
import subprocess
import sys
import time
from typing import Any

EXPECTED_BOARD = "jiorouter,ax6000-jidu6111"
EXPECTED_TARGET = "qualcommbe/ipq95xx"
VALID_ARCH = "aarch64_cortex-a53"
MAX_REPLY = 512 * 1024
PACKAGES = (
    "kernel",
    "nicx-telemetry", "luci-app-nicx-telemetry",
    "adguardhome", "luci-app-adguardhome",
    "sqm-scripts", "sqm-autorate", "cake-autorate", "luci-app-sqm",
    "qosify", "luci-app-qosify",
    "adblock-fast", "luci-app-adblock-fast",
    "https-dns-proxy", "luci-app-https-dns-proxy",
    "wireguard-tools", "luci-proto-wireguard",
    "zram-swap", "nlbwmon", "luci-app-nlbwmon",
)
SOURCE_FILES = (
    ("meminfo", "/proc/meminfo"),
    ("softnet_stat", "/proc/net/softnet_stat"),
    ("psi_cpu", "/proc/pressure/cpu"),
    ("psi_memory", "/proc/pressure/memory"),
    ("psi_io", "/proc/pressure/io"),
    ("conntrack", "/proc/net/nf_conntrack"),
    ("nicx_status", "/tmp/nicx-telemetry/status.json"),
    ("apk_db", "/lib/apk/db/installed"),
    ("cake_autorate_config", "/etc/cake-autorate/config.primary.sh"),
    ("sqm_config", "/etc/config/sqm"),
)

KEY_HASH = re.compile(r"^[0-9a-f]{64}$")
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+~-]{0,79}$")
VERSION = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+~:-]{0,127}$")
KERNEL = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(?:[-._+~][A-Za-z0-9._+~-]+)?$")
COMMIT = re.compile(r"^source_commit=([0-9a-f]{40})\nbuild_id=([0-9a-f]{32})$")
PROBES = r"""for pair in meminfo:/proc/meminfo softnet_stat:/proc/net/softnet_stat psi_cpu:/proc/pressure/cpu psi_memory:/proc/pressure/memory psi_io:/proc/pressure/io conntrack:/proc/net/nf_conntrack nicx_status:/tmp/nicx-telemetry/status.json apk_db:/lib/apk/db/installed cake_autorate_config:/etc/cake-autorate/config.primary.sh sqm_config:/etc/config/sqm; do key=${pair%%:*}; file=${pair#*:}; if [ -r "$file" ]; then printf '%s=readable\n' "$key"; else printf '%s=unavailable\n' "$key"; fi; done"""
ROM_CHECK = r"""if test -d /rom/etc && test -r /rom/etc && test -x /rom/etc; then p=/rom/etc/jidu6111-build; if test -f "$p" && test ! -L "$p"; then cat "$p"; else exit 3; fi; else exit 3; fi"""
# Independent package-manager inventory attestation. This reads only the
# installed APK DB count and digest; never emits package names or raw DB.
# Two identical before/after proofs fence package DB replacement during query.
DB_PROOF = r"""f=/lib/apk/db/installed; if test -f "$f" && test -r "$f" && test ! -L "$f"; then n=$(awk 'substr($0,1,2)=="P:"{n++}END{print n+0}' "$f") || exit 2; h=$(sha256sum "$f") || exit 2; printf '%s %s\n' "$n" "${h%% *}"; else exit 2; fi"""

class EvidenceMissing(Exception):
    """A source may not be treated as observed or absent."""


def parse_address(raw: str) -> str:
    try:
        address = ipaddress.ip_address(raw)
    except ValueError as exc:
        raise ValueError("A literal private LAN IPv4 address is required") from exc
    lan_networks = (
        ipaddress.ip_network("10.0.0.0/8"),
        ipaddress.ip_network("172.16.0.0/12"),
        ipaddress.ip_network("192.168.0.0/16"),
    )
    if not isinstance(address, ipaddress.IPv4Address) or not any(address in network for network in lan_networks):
        raise ValueError("A literal private LAN IPv4 address is required")
    return str(address)


def bounded_exec(argv: list[str], *, limit: int, timeout: float = 12) -> bytes:
    """Stream, hard-cap and discard private stderr. Kill on overflow/timeout."""
    try:
        child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                 stderr=subprocess.DEVNULL)
    except OSError as exc:
        raise EvidenceMissing("ssh_unreachable_or_untrusted") from exc
    selector = selectors.DefaultSelector()
    deadline = time.monotonic() + timeout
    try:
        assert child.stdout is not None
        fd = child.stdout.fileno()
        os.set_blocking(fd, False)
        selector.register(child.stdout, selectors.EVENT_READ)
        data = bytearray()
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not selector.select(remaining):
                raise EvidenceMissing("ssh_timeout")
            try:
                chunk = os.read(fd, min(65536, limit - len(data) + 1))
            except BlockingIOError:
                continue
            if not chunk:
                break
            data.extend(chunk)
            if len(data) > limit:
                raise EvidenceMissing("source_too_large")
        try:
            result = child.wait(timeout=max(0.001, deadline - time.monotonic()))
        except subprocess.TimeoutExpired as exc:
            raise EvidenceMissing("ssh_timeout") from exc
        if result != 0:
            raise EvidenceMissing("source_read_failed")
        return bytes(data)
    except OSError as exc:
        raise EvidenceMissing("source_stream_failed") from exc
    finally:
        selector.close()
        try:
            if child.poll() is None:
                child.kill()
            child.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):
            pass
        if child.stdout is not None:
            child.stdout.close()


def read(ssh_address: str, command: tuple[str, ...], *, limit: int = MAX_REPLY) -> str:
    """Strict known-host, passwordless, direct SSH; no config proxy or writes."""
    ssh = [
        "ssh", "-F", "/dev/null", "-T",
        "-o", "BatchMode=yes", "-o", "PasswordAuthentication=no",
        "-o", "KbdInteractiveAuthentication=no", "-o", "StrictHostKeyChecking=yes",
        "-o", "UpdateHostKeys=no", "-o", "ClearAllForwardings=yes",
        "-o", "ProxyJump=none", "-o", "ProxyCommand=none",
        "-o", "PermitLocalCommand=no", "-o", "GSSAPIAuthentication=no",
        "-o", "ControlMaster=no", "-o", "ConnectTimeout=6",
        "-o", "ConnectionAttempts=1", "-o", "LogLevel=ERROR",
        "--", f"root@{ssh_address}", shlex.join(command),
    ]
    payload = bounded_exec(ssh, limit=limit)
    try:
        return payload.decode("utf-8", "strict").strip()
    except UnicodeError as exc:
        raise EvidenceMissing("invalid_utf8_source") from exc


def require_board(board: str, observed: str) -> str:
    if board != EXPECTED_BOARD:
        raise EvidenceMissing("board_mismatch")
    try:
        payload = json.loads(observed)
        if not isinstance(payload, dict) or payload.get("board_name") != EXPECTED_BOARD:
            raise ValueError("wrong board")
        release = payload.get("release")
        target = release.get("target") if isinstance(release, dict) else None
        if target != EXPECTED_TARGET:
            raise ValueError("unexpected firmware target")
        return target
    except (ValueError, TypeError) as exc:
        raise EvidenceMissing("unverified_ubus_board") from exc


def db_proof(raw: str | None) -> tuple[int, str] | None:
    if raw is None:
        return None
    match = re.fullmatch(r"([1-9][0-9]{0,4}) ([0-9a-f]{64})", raw)
    if match and int(match.group(1)) <= 8192:
        return int(match.group(1)), match.group(2)
    return None


def package_snapshot(raw: str, uname: str, proof: tuple[int, str] | None = None) -> dict[str, Any]:
    """A complete APK query plus independent stable raw DB count proves absence."""
    try:
        entries = json.loads(raw)
        if (not isinstance(entries, list) or not entries or len(entries) > 8192 or
                proof is None or len(entries) != proof[0]):
            raise ValueError("unverified or mismatched installed DB count")
        discovered: dict[str, str] = {}
        for row in entries:
            if not isinstance(row, dict):
                raise ValueError("invalid row")
            name, version, arch = row.get("name"), row.get("version"), row.get("arch")
            if not isinstance(name, str) or not NAME.fullmatch(name):
                raise ValueError("invalid package name")
            if (not isinstance(version, str) or not VERSION.fullmatch(version) or
                    version.lower().startswith("eyj") or
                    any(mark in version.lower() for mark in ("token", "password", "secret", "api_key", "apikey", "nxd_", "nxe_"))):
                raise ValueError("invalid or sensitive-looking package version")
            if not isinstance(arch, str) or not re.fullmatch(r"[A-Za-z0-9_+-]{1,48}", arch):
                raise ValueError("invalid package architecture")
            if name in ("kernel", "nicx-telemetry") and arch != VALID_ARCH:
                raise ValueError("native package architecture mismatch")
            if name == "luci-app-nicx-telemetry" and arch != "noarch":
                raise ValueError("LuCI package architecture mismatch")
            if name in discovered:
                raise ValueError("duplicate package")
            discovered[name] = version
        installed_kernel = discovered.get("kernel")
        if not installed_kernel or not (installed_kernel == uname or installed_kernel.startswith(uname + "~")):
            raise ValueError("kernel version not proven")
        native, luci = discovered.get("nicx-telemetry"), discovered.get("luci-app-nicx-telemetry")
        if native and luci:
            pair = "matches" if native == luci else "version_mismatch"
        elif native or luci:
            pair = "partial_installed_pair"
        else:
            pair = "both_not_installed"
        return {
            "status": "observed_complete",
            "monitor_pair_status": pair,
            "installed_count": len(discovered),
            "selected": {
                name: ({"status": "installed", "version": discovered[name]} if name in discovered
                       else {"status": "not_installed", "reason": "absent_in_complete_installed_inventory"})
                for name in PACKAGES
            },
        }
    except (ValueError, TypeError):
        return {
            "status": "unavailable",
            "reason": "invalid_incomplete_or_kernel_mismatched_installed_inventory",
            "selected": {name: {"status": "unknown", "reason": "installed_inventory_unavailable"}
                         for name in PACKAGES},
        }


def trust_snapshot(raw: str) -> dict[str, Any]:
    hashes: set[str] = set()
    for row in raw.splitlines():
        parts = row.split(maxsplit=1)
        if len(parts) != 2 or not KEY_HASH.fullmatch(parts[0]) or not parts[1].startswith("/etc/apk/keys/"):
            return {"status": "unavailable", "reason": "unverified_key_fingerprint_source"}
        hashes.add(parts[0])
    if not hashes:
        return {"status": "unavailable", "reason": "missing_trusted_key_fingerprints"}
    return {"status": "observed", "sha256": sorted(hashes)}


def probe_snapshot(raw: str) -> dict[str, Any]:
    accepted: dict[str, str] = {}
    for line in raw.splitlines():
        if "=" not in line:
            raise EvidenceMissing("malformed_source_probe")
        key, value = line.split("=", 1)
        if key not in dict(SOURCE_FILES) or key in accepted or value not in ("readable", "unavailable"):
            raise EvidenceMissing("malformed_source_probe")
        accepted[key] = value
    if len(accepted) != len(SOURCE_FILES):
        raise EvidenceMissing("incomplete_source_probe")
    # Readable is not proof of valid data, and unavailable is not zero.
    return {name: ({"status": "readable_not_validated"} if accepted[name] == "readable"
                   else {"status": "unavailable", "reason": "missing_or_unreadable"})
            for name, _ in SOURCE_FILES}


def optional_source(reader: Any, address: str, command: tuple[str, ...], *, size: int = MAX_REPLY) -> str | None:
    try:
        return reader(address, command, limit=size)
    except EvidenceMissing:
        return None


def inspect(address: str, reader: Any = read) -> dict[str, Any]:
    """Return a privacy-minimized snapshot, no raw SSH response strings."""
    board = reader(address, ("cat", "/tmp/sysinfo/board_name"), limit=128)
    board_json = reader(address, ("ubus", "call", "system", "board"), limit=8192)
    target = require_board(board, board_json)
    arch = reader(address, ("cat", "/etc/apk/arch"), limit=96)
    if arch != VALID_ARCH:
        raise EvidenceMissing("architecture_mismatch")
    uname = reader(address, ("uname", "-r"), limit=128)
    if not KERNEL.fullmatch(uname):
        raise EvidenceMissing("invalid_kernel_identity")

    # Refuse a syntactically complete but filtered/partial JSON subset: APK's
    # own query count must equal the direct installed DB record count, and the
    # DB content digest must remain exactly stable across the independent query.
    before = db_proof(optional_source(reader, address, ("sh", "-c", DB_PROOF), size=128))
    installed_raw = optional_source(reader, address, (
        "apk", "--no-cache", "--network=no", "--repositories-file", "/dev/null",
        "query", "--from", "installed", "--fields", "name,version,arch",
        "--format", "json", "*",
    ))
    after = db_proof(optional_source(reader, address, ("sh", "-c", DB_PROOF), size=128))
    proof = before if before is not None and before == after else None
    installed = package_snapshot(installed_raw, uname, proof) if installed_raw is not None else {
        "status": "unavailable", "reason": "installed_inventory_query_failed",
        "selected": {name: {"status": "unknown", "reason": "installed_inventory_unavailable"}
                     for name in PACKAGES},
    }

    key_raw = optional_source(reader, address, (
        "find", "/etc/apk/keys", "-maxdepth", "1", "-type", "f",
        "-exec", "sha256sum", "{}", ";",
    ), size=8192)
    keys = trust_snapshot(key_raw) if key_raw is not None else {
        "status": "unavailable", "reason": "trusted_key_source_not_readable",
    }
    rom = optional_source(reader, address, ("sh", "-c", ROM_CHECK), size=192)
    match = COMMIT.fullmatch(rom) if rom is not None else None
    marker = ({"status": "observed", "source_commit": match.group(1), "build_id": match.group(2)}
              if match else {"status": "unavailable", "reason": "missing_or_invalid_rom_build_marker"})

    probe_raw = optional_source(reader, address, ("sh", "-c", PROBES), size=4096)
    try:
        probes = probe_snapshot(probe_raw) if probe_raw is not None else {
            name: {"status": "unavailable", "reason": "source_probe_failed"}
            for name, _ in SOURCE_FILES
        }
    except EvidenceMissing:
        probes = {name: {"status": "unavailable", "reason": "incomplete_source_probe"}
                  for name, _ in SOURCE_FILES}

    pair_incoherent = installed.get("monitor_pair_status") in ("version_mismatch", "partial_installed_pair")
    return {
        "snapshot_kind": "read_only_no_payload_or_credentials",
        "board": board,
        "target": target,
        "apk_arch": arch,
        "kernel_uname": uname,
        "rom_build": marker,
        "apk_trust_public_key_hashes": keys,
        "installed_packages": installed,
        "source_access_not_value": probes,
        "release_gate": ("BLOCKED_MONITOR_PACKAGE_PAIR_INCOHERENT" if pair_incoherent else
                         "IDENTITY_ONLY_INCOMPLETE" if
                         marker["status"] != "observed" or keys["status"] != "observed" or
                         installed["status"] != "observed_complete" else
                         "IDENTITY_OBSERVED_NOT_DEPLOYMENT_APPROVED"),
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--router", required=True, help="explicit private LAN IPv4 host with pinned SSH host key")
    opts = ap.parse_args(argv)
    try:
        report = inspect(parse_address(opts.router))
    except (ValueError, EvidenceMissing) as exc:
        code = str(exc) if isinstance(exc, EvidenceMissing) else "invalid_router_argument"
        report = {"snapshot_kind": "read_only_no_payload_or_credentials",
                  "release_gate": "BLOCKED", "reason": code,
                  "installed_packages": {"status": "unavailable"}}
        print(json.dumps(report, sort_keys=True))
        return 2
    print(json.dumps(report, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
