"""Offline identity of the selected V2 schema at an exact committed source.

This is source provenance, not a database migration, signature check or
release/deployment authorization. No working-tree or hosted state is inferred.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
LINEAGE = "tests/database/fixture-lineage.json"
SELECTED = (
    "compact-runtime.sql", "compact-billing.sql", "compact-live.sql",
    "compact-history.sql", "compact-control.sql", "compact-ingest.sql",
    "compact-reclaim.sql",
)


def canonical_bytes(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def schema_identity(source_commit, root=ROOT):
    if not isinstance(source_commit, str) or not re.fullmatch(r"[a-f0-9]{40}", source_commit):
        raise ValueError("Expected an exact source commit")
    def git(*args):
        return subprocess.check_output(["git", "--no-replace-objects", *args], cwd=root, stderr=subprocess.DEVNULL, timeout=15)
    if git("cat-file", "-t", source_commit).strip() != b"commit":
        raise ValueError("Expected a commit object")
    # Read only the approved manifest and seven known source paths. Do not
    # follow arbitrary file names from metadata or silently use the checkout.
    def read(path):
        return git("show", source_commit + ":" + path)
    manifest = json.loads(read(LINEAGE))
    if not isinstance(manifest, dict) or manifest.get("selected_v2") != list(SELECTED):
        raise ValueError("Unexpected selected V2 schema order")
    files = []
    for name in SELECTED:
        path = "v2/schema/" + name
        data = read(path)
        if not data.strip():
            raise ValueError("Empty selected V2 schema")
        files.append({"path": path, "sha256": hashlib.sha256(data).hexdigest()})
    identity = {"schema_version": 2, "files": files}
    return {"source_commit": source_commit, **identity,
            "schema_sha256": hashlib.sha256(canonical_bytes(identity)).hexdigest()}


def require_schema_identity(value, source_commit, root=ROOT):
    expected = schema_identity(source_commit, root)
    if not isinstance(value, dict) or canonical_bytes(value) != canonical_bytes(expected):
        raise ValueError("Selected V2 schema identity mismatch")
    return expected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-commit", required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(schema_identity(args.source_commit), indent=2, sort_keys=True))
    except (OSError, ValueError, subprocess.SubprocessError):
        print("Cannot verify exact selected V2 schema source", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
