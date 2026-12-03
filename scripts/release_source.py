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
from schema_identity import ROOT, schema_identity
from release_trust import PUBLIC_KEY, FIRMWARE_PEM_SHA256, require_digest


def verify_source(commit, tag):
    release = ReleaseVersion.parse(tag)
    release.require_official_release()
    def git(*args):
        return subprocess.check_output(["git", "--no-replace-objects", *args],
                                       cwd=ROOT, stderr=subprocess.DEVNULL, timeout=20)
    if git("rev-parse", "HEAD").decode().strip() != commit or git("status", "--porcelain"):
        raise ValueError("Expected a clean checkout of the exact release source")
    identity = schema_identity(commit, ROOT)
    def read(path):
        return git("show", commit + ":" + path)
    reference = json.loads(read("scripts/v2-catalog-reference.json"))
    if (reference.get("postgres_major") != 17
            or reference.get("schema_sha256") != identity["schema_sha256"]
            or reference.get("catalog_query_sha256") !=
                hashlib.sha256(read("scripts/v2-catalog.sql")).hexdigest()):
        raise ValueError("Selected V2 schema/catalog source requires qualification")
    require_digest(PUBLIC_KEY, FIRMWARE_PEM_SHA256, 16384)
    if hashlib.sha256(read("scripts/trust/firmware.pub")).hexdigest() != FIRMWARE_PEM_SHA256:
        raise ValueError("Committed firmware trust anchor mismatch")
    spec = importlib.util.spec_from_file_location("preview_config", ROOT / "scripts/preview-config.py")
    preview = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(preview)
    preview.validate(json.loads(read("apps/worker/wrangler.jsonc")))
    paths = git("ls-tree", "-r", "--name-only", commit, "--",
                "openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry").decode().splitlines()
    if paths != ["openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry/common.sh"]:
        raise ValueError("Native V2 source contains unexpected legacy runtime files")
    return identity


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--release-tag", required=True)
    args = parser.parse_args()
    print(json.dumps(verify_source(args.source_commit, args.release_tag), sort_keys=True))
