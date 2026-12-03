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
from schema_identity import ROOT, require_schema_identity, schema_identity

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


NATIVE_STATIC = {
    "etc/config/nicx-telemetry": 0o644,
    "etc/hotplug.d/ntp/90-nicx-telemetry": 0o644,
    "etc/init.d/nicx-telemetry": 0o755,
    "lib/upgrade/keep.d/nicx-telemetry": 0o644,
    "usr/lib/nicx-telemetry/common.sh": 0o644,
    "usr/libexec/rpcd/nicx.telemetry": 0o755,
}
NATIVE_BINARIES = {
    "usr/lib/nicx-telemetry/" + name: 0o755
    for name in ("nicx-daemon", "nicx-capture", "nicx-http")
}
LUCI_STATIC = {
    "www/luci-static/resources/nicx-telemetry.css": 0o644,
    "www/luci-static/resources/view/nicx-telemetry.js": 0o644,
    "usr/share/luci/menu.d/luci-app-nicx-telemetry.json": 0o644,
    "usr/share/rpcd/acl.d/luci-app-nicx-telemetry.json": 0o644,
}


def check_payload(root, package, commit, version):
    """Check an already signature-verified, privately extracted APK.
    Compare shipped static files to immutable source, not working-tree files.
    This is not ELF/ABI, dependency, installation or runtime qualification.
    """
    if package == "nicx-telemetry":
        static = NATIVE_STATIC
        prefix = "openwrt/nicx-telemetry/files/"
        modes = {**static, **NATIVE_BINARIES,
                 "usr/lib/nicx-telemetry/version": 0o644}
        metadata = {"lib/apk/packages/nicx-telemetry." + name: 0o644
                    for name in ("list", "conffiles", "conffiles_static")}
    elif package == "luci-app-nicx-telemetry":
        static = LUCI_STATIC
        prefix = "openwrt/luci-app-nicx-telemetry/"
        modes = dict(static)
        metadata = {"lib/apk/packages/luci-app-nicx-telemetry.list": 0o644}
    else:
        raise ValueError("Unexpected local candidate package")
    expected = {**modes, **metadata}
    seen = set()
    allowed_dirs = {str(parent) for name in expected for parent in Path(name).parents
                    if str(parent) != "."}
    if package == "nicx-telemetry":
        allowed_dirs.add("etc/nicx-telemetry")
    if not stat.S_ISDIR(root.lstat().st_mode):
        raise ValueError("Invalid local candidate payload root")
    for current, dirs, files in os.walk(root, followlinks=False):
        here = Path(current)
        for name in dirs:
            path = here / name
            if (not stat.S_ISDIR(path.lstat().st_mode)
                    or str(path.relative_to(root)) not in allowed_dirs):
                raise ValueError("Unexpected local candidate payload directory")
            if str(path.relative_to(root)) == "etc/nicx-telemetry" and stat.S_IMODE(path.lstat().st_mode) != 0o700:
                raise ValueError("Unsafe local candidate credential directory mode")
        for name in files:
            path = here / name
            rel = str(path.relative_to(root))
            info = path.lstat()
            if (rel not in expected or rel in seen or not stat.S_ISREG(info.st_mode)
                    or stat.S_IMODE(info.st_mode) != expected[rel]
                    or not 0 < info.st_size <= MAX_ARTIFACT or info.st_nlink != 1):
                raise ValueError("Unexpected or unsafe local candidate payload")
            seen.add(rel)
            if rel in static:
                source = prefix + ("htdocs/" + rel[4:] if package != "nicx-telemetry"
                                   and rel.startswith("www/") else "root/" + rel
                                   if package != "nicx-telemetry" else rel)
                data = subprocess.check_output(
                    ["git", "--no-replace-objects", "show", commit + ":" + source],
                    cwd=ROOT, stderr=subprocess.DEVNULL, timeout=15)
                if path.read_bytes() != data:
                    raise ValueError("Local candidate static payload differs from source")
            elif rel == "usr/lib/nicx-telemetry/version" and path.read_bytes() != (version + "\n").encode("ascii"):
                raise ValueError("Local candidate payload version mismatch")
    if seen != set(expected):
        raise ValueError("Incomplete local candidate payload")
    if package == "nicx-telemetry" and not (root / "etc/nicx-telemetry").is_dir():
        raise ValueError("Missing local candidate credential directory")


def verify_test_pair(directory, packages, apk, test_key, fingerprint, source_commit=None):
    """Verify the exact two APKs under one explicitly supplied public key."""
    apk = apk.resolve(strict=True)
    regular(test_key, 16384)
    env = {name: os.environ[name] for name in
           ("PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ") if name in os.environ}
    with tempfile.TemporaryDirectory(prefix="nicx-beta-test-key-") as work:
        scratch = Path(work)
        keys = scratch / "keys"
        keys.mkdir()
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
            if source_commit is not None:
                root = scratch / ("payload-" + expected["name"])
                root.mkdir()
                subprocess.run([str(apk), "--network=no", "--keys-dir", str(keys),
                                "extract", "--no-chown", "--destination", str(root),
                                str(directory / name)], check=True, env=env,
                               capture_output=True, timeout=30)
                check_payload(root, expected["name"], source_commit, expected["version"])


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


def verify(directory, commit, tag, apk, test_key):
    packages = expected_packages(tag)
    names = set(packages) | {BUNDLE, SCHEMA, "SOURCE_COMMIT", "SIGNING_KEY_SHA256"}
    manifest = read_manifest(directory, names)
    directory = directory.resolve(strict=True)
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
    verify_test_pair(directory, packages, apk, test_key, fingerprint, commit)
    # Recheck exact artifacts after local external verification; callers must
    # also hold the agreed freeze and preserve independent build provenance.
    if any(digest(directory / name) != checksum for name, checksum in manifest.items()):
        raise ValueError("Local candidate changed during inspection")
    return {"source_commit": commit, "release_tag": tag,
            "schema_sha256": schema["schema_sha256"], "files": manifest,
            "signing_fingerprint": fingerprint, "trust": "local-test-key-only",
            "scope": "offline artifact identity only; no release or deployment readiness"}


def assemble(destination, package_directory, bundle, commit, tag, apk, test_key):
    """Assemble an existing test-key package pair and matching candidate bundle.

    The input directory is exactly the output of build-monitor-apks.sh.
    Keep the original APK hashes rather than bless changed input bytes.
    No build, signing, network access or publication occurs here.
    """
    packages = expected_packages(tag)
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
    if bundle.name != BUNDLE:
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
        shutil.copyfile(bundle, destination / BUNDLE)
        (destination / BUNDLE).chmod(0o600)
        (destination / SCHEMA).write_text(json.dumps(identity, indent=2, sort_keys=True) + "\n")
        (destination / SCHEMA).chmod(0o600)
        if any(digest(destination / name) != checksum for name, checksum in original.items()) or digest(
                destination / BUNDLE) != bundle_hash:
            raise ValueError("Local build input changed during assembly")
        manifest = {name: digest(destination / name) for name in names | {BUNDLE, SCHEMA}}
        (destination / "SHA256SUMS").write_text("".join(
            f"{manifest[name]}  {name}\n" for name in sorted(manifest)))
        (destination / "SHA256SUMS").chmod(0o600)
        return verify(destination, commit, tag, apk, test_key)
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
    parser.add_argument("--assemble-from", type=Path, help="Original local APK build directory")
    parser.add_argument("--candidate-bundle", type=Path, help="Existing candidate-only web bundle")
    args = parser.parse_args()
    if (args.assemble_from is None) != (args.candidate_bundle is None):
        parser.error("Supply both --assemble-from and --candidate-bundle, or neither")
    try:
        if args.assemble_from is None:
            result = verify(args.directory, args.source_commit, args.release_tag,
                            args.apk_bin, args.test_monitor_key)
        else:
            result = assemble(args.directory, args.assemble_from, args.candidate_bundle,
                              args.source_commit, args.release_tag, args.apk_bin, args.test_monitor_key)
        print(json.dumps(result, sort_keys=True))
    except (OSError, ValueError, subprocess.SubprocessError):
        print("Local Beta artifact inspection failed; check exact inputs and test signature", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
