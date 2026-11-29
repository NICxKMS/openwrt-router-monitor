#!/usr/bin/env python3
"""Validate published release artifacts before a channel-specific deployment."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from release_version import ReleaseVersion


def expected_names(version):
    return {
        "nicx-telemetry-" + version.apk_version + ".apk",
        "luci-app-nicx-telemetry-" + version.apk_version + ".apk",
        "monitor-bundle.tar.gz", "SOURCE_COMMIT", "SIGNING_KEY_SHA256",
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
    if {p.name for p in directory.iterdir()} != expected | {"SHA256SUMS"}:
        raise ValueError("Unexpected or missing release files")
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
        if not path.is_file() or path.is_symlink() or path.stat().st_size > 96 * 1024 * 1024:
            raise ValueError("Invalid release artifact")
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
    return version.channel


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("event", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("commit")
    args = parser.parse_args()
    print(validate(json.loads(args.event.read_text()), args.directory, args.commit))
