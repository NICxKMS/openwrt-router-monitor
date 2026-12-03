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


# Qualified against the preserved original schema source and a fresh PG17.12
# catalog rehearsal. Changing these pins requires independent review and CI.
REVIEWED_CATALOG_SCHEMA_SOURCE = "ba0b9789fb0f9a5270f83c885fe74c6538e84ea1"
REVIEWED_CATALOG_REFERENCE_SHA256 = "4f3140db78874f2c4a622ba8a54580f5e8d98f61c9bba2d6d1c407c0484a41cb"

def catalog_reference(source_commit, root=ROOT):
    """Read only committed catalog inputs; verify against reviewed pins.

    This is a source qualification check, not independent attestation of an
    arbitrary untrusted checkout. Protected source review and exact CI remain
    separate mandatory prerequisites for official publication.
    """
    selected = schema_identity(source_commit, root)
    def read(path):
        return subprocess.check_output(
            ["git", "--no-replace-objects", "show", source_commit + ":" + path],
            cwd=root, stderr=subprocess.DEVNULL, timeout=15)
    reference = json.loads(read("scripts/v2-catalog-reference.json"))
    if (not isinstance(reference, dict)
            or set(reference) != {"postgres_major", "reference_source_commit", "schema_sha256", "catalog_query_sha256", "catalog_sha256"}
            or type(reference["postgres_major"]) is not int or reference["postgres_major"] != 17
            or reference["reference_source_commit"] != REVIEWED_CATALOG_SCHEMA_SOURCE
            or hashlib.sha256(canonical_bytes(reference)).hexdigest() != REVIEWED_CATALOG_REFERENCE_SHA256
            or reference["schema_sha256"] != selected["schema_sha256"]
            or reference["catalog_query_sha256"] != hashlib.sha256(read("scripts/v2-catalog.sql")).hexdigest()):
        raise ValueError("Selected V2 schema/catalog source requires qualification")
    historical = schema_identity(REVIEWED_CATALOG_SCHEMA_SOURCE, root)
    if historical["schema_sha256"] != selected["schema_sha256"] or historical["files"] != selected["files"]:
        raise ValueError("Selected V2 schema differs from qualified historical source")
    return selected, reference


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
