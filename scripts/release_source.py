"""Offline source qualification for the first V2 Beta publication.

This does not attest CI, actual firmware signing, a live environment, or
activation readiness. The calling preparation/workflow gates verify those
applicable independent prerequisites.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess

from release_version import ReleaseVersion
from schema_identity import ROOT, catalog_reference
from release_trust import PUBLIC_KEY, FIRMWARE_PEM_SHA256, require_digest


def verify_source(commit, tag):
    release = ReleaseVersion.parse(tag)
    release.require_official_release()
    return _verify_exact_source(commit)


def verify_local_alpha_source(commit, tag):
    ReleaseVersion.parse(tag).require_local_alpha_release()
    return _verify_exact_source(commit)


def verify_local_private_update_source(commit, tag):
    ReleaseVersion.parse(tag).require_local_private_update_candidate()
    return _verify_exact_source(commit)


def _verify_exact_source(commit):
    def git(*args):
        return subprocess.check_output(["git", "--no-replace-objects", *args],
                                       cwd=ROOT, stderr=subprocess.DEVNULL, timeout=20)
    if git("rev-parse", "HEAD").decode().strip() != commit or git("status", "--porcelain"):
        raise ValueError("Expected a clean checkout of the exact release source")
    identity, _reference = catalog_reference(commit, ROOT)
    def read(path):
        return git("show", commit + ":" + path)
    require_digest(PUBLIC_KEY, FIRMWARE_PEM_SHA256, 16384)
    if hashlib.sha256(read("scripts/trust/firmware.pub")).hexdigest() != FIRMWARE_PEM_SHA256:
        raise ValueError("Committed firmware trust anchor mismatch")
    spec = importlib.util.spec_from_file_location("preview_config", ROOT / "scripts/preview-config.py")
    preview = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(preview)
    preview.validate(json.loads(read("apps/worker/wrangler.jsonc")))
    paths = git("ls-tree", "-r", commit, "--",
                "openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry").decode().splitlines()
    expected = {"openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry/" + name
                for name in ("common.sh", "channel.sh")}
    if (len(paths) != len(expected)
            or any(not path.startswith("100644 blob ") for path in paths)
            or {path.split("\t", 1)[-1] for path in paths} != expected):
        raise ValueError("Native V2 source contains unexpected legacy runtime files")
    return identity


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--release-tag", required=True)
    parser.add_argument("--local-alpha", action="store_true", help="Verify clean first-Alpha source; no CI or live authorization")
    args = parser.parse_args()
    verify = verify_local_alpha_source if args.local_alpha else verify_source
    print(json.dumps(verify(args.source_commit, args.release_tag), sort_keys=True))
