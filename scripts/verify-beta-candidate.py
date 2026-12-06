#!/usr/bin/env python3
"""Check a private, local-only V2 Alpha/Beta rehearsal artifact set.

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
from apk_identity import (NATIVE_STATIC, NATIVE_BINARIES, LUCI_STATIC,
                          check_payload, verify_apk_pair as verify_test_pair)
from schema_identity import ROOT, require_schema_identity, schema_identity
from release_trust import FIRMWARE_DER_SHA256, APK_BINARY_SHA256, MAX_BINARY, require_digest

MAX_ARTIFACT = 96 * 1024 * 1024
BUNDLE = "monitor-candidate.tar.gz"
PRIVATE_UPDATE_BUNDLE = "monitor-private-update-candidate.tar.gz"
SCHEMA = "SCHEMA_IDENTITY.json"
SMALL = {"SOURCE_COMMIT": 80, "SIGNING_KEY_SHA256": 80,
         SCHEMA: 4096, "SHA256SUMS": 8192}


def expected_packages(tag, *, private_update=False):
    version = ReleaseVersion.parse(tag)
    if private_update:
        version.require_local_private_update_candidate()
    elif version.channel == "alpha":
        version.require_local_alpha_release()
    elif version.series != "2.0" or version.channel != "beta":
        raise ValueError("Expected a local V2.0 Beta candidate or initial Alpha")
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



def read_manifest(directory, names):
    """Validate the exact existing manifest; never regenerate input digests."""
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("Expected a private local candidate directory")
    directory = directory.resolve(strict=True)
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
    return manifest


def verify(directory, commit, tag, apk, test_key, *, private_update=False):
    packages = expected_packages(tag, private_update=private_update)
    bundle_name = PRIVATE_UPDATE_BUNDLE if private_update else BUNDLE
    names = set(packages) | {bundle_name, SCHEMA, "SOURCE_COMMIT", "SIGNING_KEY_SHA256"}
    manifest = read_manifest(directory, names)
    directory = directory.resolve(strict=True)
    if not re.fullmatch(r"[a-f0-9]{40}", commit) or (directory / "SOURCE_COMMIT").read_text() != commit + "\n":
        raise ValueError("Local candidate source mismatch")
    fingerprint = (directory / "SIGNING_KEY_SHA256").read_text().strip()
    if not re.fullmatch(r"[a-f0-9]{64}", fingerprint):
        raise ValueError("Invalid local candidate signing fingerprint")
    if private_update and fingerprint == FIRMWARE_DER_SHA256:
        raise ValueError("Private update candidate requires a separate test key")
    schema = require_schema_identity(
        json.loads((directory / SCHEMA).read_text(), object_pairs_hook=unique_object), commit)
    # Reuse the bounded, inspection-only archive validation. No extraction,
    # no release unpacker or deployment config is invoked.
    result = json.loads(subprocess.check_output(
        [sys.executable, "-B", str(ROOT / "scripts/monitor-bundle.py"),
         ("inspect-local-private-update" if private_update else
          "inspect-local-alpha" if ReleaseVersion.parse(tag).channel == "alpha" else "inspect-local-beta"),
         str(directory / bundle_name), "--source-commit",
         commit, "--release-tag", tag], cwd=ROOT, stderr=subprocess.PIPE,
        timeout=60))
    if (result.get("bundle_sha256") != manifest[bundle_name]
            or result.get("metadata", {}).get("schema_sha256") != schema["schema_sha256"]):
        raise ValueError("Local candidate bundle or schema mismatch")
    if private_update:
        require_digest(apk, APK_BINARY_SHA256, MAX_BINARY)
    verify_test_pair(directory, packages, apk, test_key, fingerprint, commit)
    # Recheck exact artifacts after local external verification; callers must
    # also hold the agreed freeze and preserve independent build provenance.
    if any(digest(directory / name) != checksum for name, checksum in manifest.items()):
        raise ValueError("Local candidate changed during inspection")
    return {"source_commit": commit, "release_tag": tag,
            "schema_sha256": schema["schema_sha256"], "files": manifest,
            "signing_fingerprint": fingerprint, "trust": "local-test-key-only",
            "scope": ("offline artifact identity only; no upgrade compatibility or deployment readiness"
                      if private_update else "offline artifact identity only; no release or deployment readiness")}


def assemble(destination, package_directory, bundle, commit, tag, apk, test_key, *, private_update=False):
    """Assemble an existing test-key package pair and matching candidate bundle.

    The input directory is exactly the output of build-monitor-apks.sh.
    Keep the original APK hashes rather than bless changed input bytes.
    No build, signing, network access or publication occurs here.
    """
    packages = expected_packages(tag, private_update=private_update)
    bundle_name = PRIVATE_UPDATE_BUNDLE if private_update else BUNDLE
    # build-monitor-apks.sh records only the two APKs in SHA256SUMS;
    # the source and public fingerprint are separate bounded metadata.
    if package_directory.is_symlink() or not package_directory.is_dir():
        raise ValueError("Expected original local APK build directory")
    package_directory = package_directory.resolve(strict=True)
    names = set(packages) | {"SOURCE_COMMIT", "SIGNING_KEY_SHA256"}
    if {p.name for p in package_directory.iterdir()} != names | {"SHA256SUMS"}:
        raise ValueError("Unexpected original APK build files")
    for name in names | {"SHA256SUMS"}:
        regular(package_directory / name, SMALL.get(name, MAX_ARTIFACT))
    original = {}
    for line in (package_directory / "SHA256SUMS").read_text().splitlines():
        fields = line.split(maxsplit=1)
        if len(fields) != 2:
            raise ValueError("Invalid original APK checksum entry")
        checksum, name = fields
        name = name.removeprefix("*").removeprefix("./")
        if name not in packages or name in original or not re.fullmatch(r"[a-f0-9]{64}", checksum):
            raise ValueError("Invalid original APK checksum entry")
        original[name] = checksum
    if set(original) != set(packages) or any(
            digest(package_directory / name) != checksum for name, checksum in original.items()):
        raise ValueError("Original APK build checksum mismatch")
    if not re.fullmatch(r"[a-f0-9]{40}", commit) or (
            package_directory / "SOURCE_COMMIT").read_text() != commit + "\n":
        raise ValueError("Original APK build source mismatch")
    identity = schema_identity(commit)
    regular(bundle, MAX_ARTIFACT)
    if bundle.name != bundle_name:
        raise ValueError("Expected candidate-only web bundle name")
    bundle_hash = digest(bundle)
    # Require a new, private directory outside the checkout; do not mutate
    # the original build or overwrite an existing candidate, even on failure.
    if destination.is_symlink() or destination.exists():
        raise FileExistsError("Local candidate destination already exists")
    destination = destination.resolve()
    if destination.is_relative_to(ROOT.resolve()) or destination.is_relative_to(package_directory):
        raise ValueError("Local candidate destination must be separate from source and APK build")
    destination.mkdir(mode=0o700)
    try:
        for name in names:
            target = destination / name
            shutil.copyfile(package_directory / name, target)
            target.chmod(0o600)
        shutil.copyfile(bundle, destination / bundle_name)
        (destination / bundle_name).chmod(0o600)
        (destination / SCHEMA).write_text(json.dumps(identity, indent=2, sort_keys=True) + "\n")
        (destination / SCHEMA).chmod(0o600)
        if any(digest(destination / name) != checksum for name, checksum in original.items()) or digest(
                destination / bundle_name) != bundle_hash:
            raise ValueError("Local build input changed during assembly")
        manifest = {name: digest(destination / name) for name in names | {bundle_name, SCHEMA}}
        (destination / "SHA256SUMS").write_text("".join(
            f"{manifest[name]}  {name}\n" for name in sorted(manifest)))
        (destination / "SHA256SUMS").chmod(0o600)
        return verify(destination, commit, tag, apk, test_key, private_update=private_update)
    except BaseException:
        # Only this invocation's exclusively created private directory.
        shutil.rmtree(destination)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--release-tag", required=True)
    parser.add_argument("--apk-bin", type=Path, required=True)
    parser.add_argument("--test-monitor-key", type=Path, required=True)
    parser.add_argument("--private-update", action="store_true", help="Explicit local private-update candidate mode; no upgrade eligibility")
    parser.add_argument("--assemble-from", type=Path, help="Original local APK build directory")
    parser.add_argument("--candidate-bundle", type=Path, help="Existing candidate-only web bundle")
    args = parser.parse_args()
    if (args.assemble_from is None) != (args.candidate_bundle is None):
        parser.error("Supply both --assemble-from and --candidate-bundle, or neither")
    try:
        if args.assemble_from is None:
            result = verify(args.directory, args.source_commit, args.release_tag,
                            args.apk_bin, args.test_monitor_key, private_update=args.private_update)
        else:
            result = assemble(args.directory, args.assemble_from, args.candidate_bundle,
                              args.source_commit, args.release_tag, args.apk_bin, args.test_monitor_key, private_update=args.private_update)
        print(json.dumps(result, sort_keys=True))
    except (OSError, ValueError, subprocess.SubprocessError):
        print("Local Alpha/Beta artifact inspection failed; check exact inputs and test signature", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
