#!/usr/bin/env python3
"""Check a private, local-only V2 Beta rehearsal artifact set.

No published-release event, deployment, live database check or signing occurs.
The supplied public key is used for local test verification only. A successful
result is not firmware trust, dependency/ABI proof, CI or release readiness.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile

from release_version import ReleaseVersion
from schema_identity import ROOT, require_schema_identity

MAX_ARTIFACT = 96 * 1024 * 1024
BUNDLE = "monitor-candidate.tar.gz"
SCHEMA = "SCHEMA_IDENTITY.json"
SMALL = {"SOURCE_COMMIT": 80, "SIGNING_KEY_SHA256": 80,
         SCHEMA: 4096, "SHA256SUMS": 8192}


def expected_packages(tag):
    version = ReleaseVersion.parse(tag)
    if version.series != "2.0" or version.channel != "beta":
        raise ValueError("Expected a local V2.0 Beta candidate")
    return {
        f"nicx-telemetry-{version.apk_version}.apk":
            {"name": "nicx-telemetry", "version": version.apk_version,
             "arch": "aarch64_cortex-a53"},
        f"luci-app-nicx-telemetry-{version.apk_version}.apk":
            {"name": "luci-app-nicx-telemetry", "version": version.apk_version,
             "arch": "noarch"},
    }


def regular(path, limit):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
        raise ValueError("Invalid local candidate file")
    return path


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def unique_object(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError("Duplicate schema manifest field")
        value[key] = item
    return value


def verify_test_pair(directory, packages, apk, test_key, fingerprint):
    """Verify the exact two APKs under one explicitly supplied public key."""
    apk = apk.resolve(strict=True)
    regular(test_key, 16384)
    env = {name: os.environ[name] for name in
           ("PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ") if name in os.environ}
    with tempfile.TemporaryDirectory(prefix="nicx-beta-test-key-") as work:
        keys = Path(work)
        key = keys / "monitor-test.pem"
        shutil.copyfile(test_key, key)
        der = subprocess.check_output(
            ["openssl", "pkey", "-pubin", "-in", str(key), "-outform", "DER"],
            env=env, stderr=subprocess.DEVNULL, timeout=15)
        if hashlib.sha256(der).hexdigest() != fingerprint:
            raise ValueError("Local candidate signing fingerprint mismatch")
        paths = [str(directory / name) for name in packages]
        subprocess.run(
            [str(apk), "--network=no", "--keys-dir", str(keys), "verify", *paths],
            check=True, env=env, capture_output=True, timeout=30)
        for name, expected in packages.items():
            report = subprocess.check_output(
                [str(apk), "--network=no", "adbdump", str(directory / name)],
                text=True, env=env, stderr=subprocess.DEVNULL, timeout=30)
            fields = re.findall(r"^  (name|version|arch): (.+)$", report, re.M)
            if len(fields) != 3 or dict(fields) != expected:
                raise ValueError("Local candidate APK name, version or architecture mismatch")


def verify(directory, commit, tag, apk, test_key):
    packages = expected_packages(tag)
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("Expected a private local candidate directory")
    directory = directory.resolve(strict=True)
    names = set(packages) | {BUNDLE, SCHEMA, "SOURCE_COMMIT", "SIGNING_KEY_SHA256"}
    if {p.name for p in directory.iterdir()} != names | {"SHA256SUMS"}:
        raise ValueError("Unexpected or missing local candidate files")
    for name in names | {"SHA256SUMS"}:
        regular(directory / name, SMALL.get(name, MAX_ARTIFACT))
    manifest = {}
    for line in (directory / "SHA256SUMS").read_text().splitlines():
        fields = line.split(maxsplit=1)
        if len(fields) != 2:
            raise ValueError("Invalid local candidate checksum entry")
        checksum, name = fields
        name = name.removeprefix("*").removeprefix("./")
        if name not in names or name in manifest or not re.fullmatch(r"[a-f0-9]{64}", checksum):
            raise ValueError("Invalid local candidate checksum entry")
        manifest[name] = checksum
    if set(manifest) != names:
        raise ValueError("Incomplete local candidate checksum manifest")
    if any(digest(directory / name) != checksum for name, checksum in manifest.items()):
        raise ValueError("Local candidate checksum mismatch")
    if not re.fullmatch(r"[a-f0-9]{40}", commit) or (directory / "SOURCE_COMMIT").read_text() != commit + "\n":
        raise ValueError("Local candidate source mismatch")
    fingerprint = (directory / "SIGNING_KEY_SHA256").read_text().strip()
    if not re.fullmatch(r"[a-f0-9]{64}", fingerprint):
        raise ValueError("Invalid local candidate signing fingerprint")
    schema = require_schema_identity(
        json.loads((directory / SCHEMA).read_text(), object_pairs_hook=unique_object), commit)
    # Reuse the bounded, inspection-only archive validation. No extraction,
    # no release unpacker or deployment config is invoked.
    result = json.loads(subprocess.check_output(
        [sys.executable, "-B", str(ROOT / "scripts/monitor-bundle.py"),
         "inspect-local-beta", str(directory / BUNDLE), "--source-commit",
         commit, "--release-tag", tag], cwd=ROOT, stderr=subprocess.DEVNULL,
        timeout=60))
    if (result.get("bundle_sha256") != manifest[BUNDLE]
            or result.get("metadata", {}).get("schema_sha256") != schema["schema_sha256"]):
        raise ValueError("Local candidate bundle or schema mismatch")
    verify_test_pair(directory, packages, apk, test_key, fingerprint)
    # Recheck exact artifacts after local external verification; callers must
    # also hold the agreed freeze and preserve independent build provenance.
    if any(digest(directory / name) != checksum for name, checksum in manifest.items()):
        raise ValueError("Local candidate changed during inspection")
    return {"source_commit": commit, "release_tag": tag,
            "schema_sha256": schema["schema_sha256"], "files": manifest,
            "signing_fingerprint": fingerprint, "trust": "local-test-key-only",
            "scope": "offline artifact identity only; no release or deployment readiness"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--release-tag", required=True)
    parser.add_argument("--apk-bin", type=Path, required=True)
    parser.add_argument("--test-monitor-key", type=Path, required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.directory, args.source_commit, args.release_tag,
                                args.apk_bin, args.test_monitor_key), sort_keys=True))
    except (OSError, ValueError, subprocess.SubprocessError):
        print("Local Beta artifact inspection failed; check exact inputs and test signature", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
