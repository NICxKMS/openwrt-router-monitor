#!/usr/bin/env python3
"""Validate published release artifacts before a channel-specific deployment."""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import stat
from pathlib import Path
from release_version import ReleaseVersion
from schema_identity import ROOT, require_schema_identity


def expected_names(version):
    version.require_native_package_release()
    return {
        "nicx-telemetry-" + version.apk_version + ".apk",
        "luci-app-nicx-telemetry-" + version.apk_version + ".apk",
        "monitor-bundle.tar.gz", "SOURCE_COMMIT", "SIGNING_KEY_SHA256", "SCHEMA_IDENTITY.json",
    }


def validate(event, directory, commit):
    release = event["release"]
    tag = release["tag_name"]
    version = ReleaseVersion.parse(tag)
    if release["draft"] or release["prerelease"] != (version.channel == "beta"):
        raise ValueError("Release flag and version channel must agree")
    if not re.fullmatch(r"[a-f0-9]{40}", commit):
        raise ValueError("Expected exact tag commit")
    expected = expected_names(version)
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("Expected regular release directory")
    if {p.name for p in directory.iterdir()} != expected | {"SHA256SUMS"}:
        raise ValueError("Unexpected or missing release files")
    small = {"SOURCE_COMMIT": 80, "SIGNING_KEY_SHA256": 80,
             "SCHEMA_IDENTITY.json": 4096, "SHA256SUMS": 8192}
    for name in expected | {"SHA256SUMS"}:
        info = (directory / name).lstat()
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= small.get(name, 96 * 1024 * 1024):
            raise ValueError("Invalid release artifact")
    manifest = {}
    for line in (directory / "SHA256SUMS").read_text().splitlines():
        digest, name = line.split(maxsplit=1)
        name = name.removeprefix("*").removeprefix("./")
        if name not in expected or name in manifest or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("Unexpected checksum entry")
        manifest[name] = digest
    if set(manifest) != expected:
        raise ValueError("Incomplete release checksum manifest")
    for name, digest in manifest.items():
        path = directory / name
        with path.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != digest:
                raise ValueError("Release artifact checksum mismatch")
    if (directory / "SOURCE_COMMIT").read_text().strip() != commit:
        raise ValueError("Release source mismatch")
    if not re.fullmatch(r"[a-f0-9]{64}", (directory / "SIGNING_KEY_SHA256").read_text().strip()):
        raise ValueError("Invalid signing fingerprint")
    if release.get("immutable") is not True:
        raise ValueError("Only immutable published releases may deploy")
    assets = release["assets"]
    if len(assets) != len(expected) + 1 or {a["name"] for a in assets} != expected | {"SHA256SUMS"}:
        raise ValueError("Published release asset list mismatch")
    for asset in assets:
        with (directory / asset["name"]).open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        if asset.get("digest") != "sha256:" + digest:
            raise ValueError("GitHub release asset digest mismatch")
    def unique_object(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError("Duplicate release schema field")
            value[key] = item
        return value
    schema = require_schema_identity(json.loads(
        (directory / "SCHEMA_IDENTITY.json").read_text(), object_pairs_hook=unique_object), commit)
    try:
        result = json.loads(subprocess.check_output(
            [sys.executable, "-B", str(ROOT / "scripts/monitor-bundle.py"),
             "inspect-release", str(directory / "monitor-bundle.tar.gz"),
             "--source-commit", commit, "--release-tag", tag],
            cwd=ROOT, stderr=subprocess.DEVNULL, timeout=60))
    except subprocess.SubprocessError:
        raise ValueError("Release bundle identity mismatch") from None
    if (result.get("bundle_sha256") != manifest["monitor-bundle.tar.gz"]
            or result.get("metadata", {}).get("schema_sha256") != schema["schema_sha256"]):
        raise ValueError("Release bundle identity mismatch")
    return version.channel


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("event", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("commit")
    args = parser.parse_args()
    print(validate(json.loads(args.event.read_text()), args.directory, args.commit))
