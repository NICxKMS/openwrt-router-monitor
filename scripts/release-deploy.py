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
from apk_identity import verify_apk_pair
from release_trust import official_inputs
from release_source import verify_source
from schema_identity import ROOT, require_schema_identity


def expected_names(version):
    version.require_native_package_release()
    return {
        "nicx-telemetry-" + version.apk_version + ".apk",
        "luci-app-nicx-telemetry-" + version.apk_version + ".apk",
        "monitor-bundle.tar.gz", "SOURCE_COMMIT", "SIGNING_KEY_SHA256", "SCHEMA_IDENTITY.json",
    }


def validate_artifacts(directory, commit, tag, *, apk_bin, published_assets=None):
    """Shared prepared/published checks; neither authorizes signing or activation."""
    if apk_bin is None:
        raise ValueError("Independent APK signing trust configuration required")
    apk_bin, trusted_public_key, trusted_fingerprint = official_inputs(apk_bin)
    version = ReleaseVersion.parse(tag)
    version.require_native_package_release()
    version.require_official_release()
    if not re.fullmatch(r"[a-f0-9]{40}", commit):
        raise ValueError("Expected exact tag commit")
    expected = expected_names(version)
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("Expected regular release directory")
    directory = directory.resolve(strict=True)
    if {p.name for p in directory.iterdir()} != expected | {"SHA256SUMS"}:
        raise ValueError("Unexpected or missing release files")
    small = {"SOURCE_COMMIT": 80, "SIGNING_KEY_SHA256": 80,
             "SCHEMA_IDENTITY.json": 4096, "SHA256SUMS": 8192}
    for name in expected | {"SHA256SUMS"}:
        info = (directory / name).lstat()
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= small.get(name, 96 * 1024 * 1024):
            raise ValueError("Invalid release artifact")
    manifest_bytes = (directory / "SHA256SUMS").read_bytes()
    manifest = {}
    for line in manifest_bytes.decode("utf-8").splitlines():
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
    if (directory / "SIGNING_KEY_SHA256").read_text().strip() != trusted_fingerprint:
        raise ValueError("Release signing fingerprint differs from independent trust anchor")
    if published_assets is not None:
        if (len(published_assets) != len(expected) + 1
                or {a["name"] for a in published_assets} != expected | {"SHA256SUMS"}):
            raise ValueError("Published release asset list mismatch")
        for asset in published_assets:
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
    packages = {
        f"nicx-telemetry-{version.apk_version}.apk":
            {"name": "nicx-telemetry", "version": version.apk_version, "arch": "aarch64_cortex-a53"},
        f"luci-app-nicx-telemetry-{version.apk_version}.apk":
            {"name": "luci-app-nicx-telemetry", "version": version.apk_version, "arch": "noarch"},
    }
    try:
        verify_apk_pair(directory.resolve(strict=True), packages, Path(apk_bin),
                        Path(trusted_public_key), trusted_fingerprint, commit)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        # Do not emit subprocess output or arbitrary path/credential text.
        raise ValueError(f"Trusted APK signature, identity or payload verification failed ({type(error).__name__})") from None
    for name, checksum in manifest.items():
        with (directory / name).open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != checksum:
                raise ValueError("Release artifact changed during verification")
    if (directory / "SHA256SUMS").read_bytes() != manifest_bytes:
        raise ValueError("Release manifest changed during verification")
    return version.deployment_channel


def validate(event, directory, commit, *, apk_bin):
    release = event["release"]
    tag = release["tag_name"]
    version = ReleaseVersion.parse(tag)
    if release.get("draft") is not False or release.get("prerelease") is not (version.environment == "beta"):
        raise ValueError("Release flag and version channel must agree")
    if release.get("immutable") is not True:
        raise ValueError("Only immutable published releases may deploy")
    assets = release.get("assets")
    if not isinstance(assets, list):
        raise ValueError("Published release asset list missing")
    return validate_artifacts(directory, commit, tag, apk_bin=apk_bin, published_assets=assets)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("event_or_tag", help="Published event JSON, or tag with --prepared")
    parser.add_argument("--prepared", action="store_true", help="Inspect local prepared assets only")
    parser.add_argument("directory", type=Path)
    parser.add_argument("commit")
    parser.add_argument("--apk-bin", type=Path, required=True)
    args = parser.parse_args()
    if args.prepared:
        verify_source(args.commit,args.event_or_tag)
        print(validate_artifacts(args.directory, args.commit, args.event_or_tag, apk_bin=args.apk_bin))
    else:
        event = json.loads(Path(args.event_or_tag).read_text())
        verify_source(args.commit,event["release"]["tag_name"])
        print(validate(event, args.directory, args.commit, apk_bin=args.apk_bin))
