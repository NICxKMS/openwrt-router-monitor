#!/usr/bin/env python3
"""V2 deployment readiness contracts; live entrypoint remains fenced."""
import hashlib
import json
import uuid
import os
from pathlib import Path
from datetime import datetime
import re
import subprocess
from urllib.parse import unquote, urlsplit
from release_version import ReleaseVersion
from schema_identity import canonical_bytes, schema_identity

ROOT = Path(__file__).resolve().parents[1]


def canonical_device_id(value):
    if not isinstance(value, str) or str(uuid.UUID(value)) != value:
        raise ValueError("Expected canonical device UUID")
    return value


def expected_devices(entries):
    """Require a nonempty operator-approved exact installed identity map."""
    if not isinstance(entries, list) or not 1 <= len(entries) <= 5:
        raise ValueError("Expected a nonempty bounded device inventory")
    result = {}
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"device_id", "version", "source_commit", "build_id"}:
            raise ValueError("Invalid expected device identity")
        device = canonical_device_id(entry["device_id"])
        if device in result:
            raise ValueError("Duplicate expected device identity")
        if (not isinstance(entry["version"], str)
                or not isinstance(entry["source_commit"], str)
                or not re.fullmatch(r"[a-f0-9]{40}", entry["source_commit"])
                or not isinstance(entry["build_id"], str)
                or not re.fullmatch(r"[a-f0-9]{32}", entry["build_id"])):
            raise ValueError("Invalid expected device inventory")
        result[device] = entry
    return result


def check_agents(release, expected, rows):
    """Validate ordinary V2 update witnesses, never authorize a cutover."""
    release.require_native_package_release()
    inventory = expected_devices(expected)
    if not isinstance(rows, list) or len(rows) != len(inventory):
        raise ValueError("Expected exact active device inventory")
    witnessed = set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Invalid V2 readiness witness")
        device = canonical_device_id(row.get("device_id"))
        if device not in inventory or device in witnessed:
            raise ValueError("Unexpected or duplicate active device")
        witnessed.add(device)
        fields = ("expected", "device_exists", "credential_exists", "credential_active",
                  "recent_active_receipt", "fresh_stored_core", "candidate_ready")
        if any(row.get(field) is not True for field in fields):
            raise ValueError("Every expected device needs current accepted V2 telemetry")
        producer = row.get("active_producer_key")
        if (not isinstance(producer, str) or not re.fullmatch(r"[1-9][0-9]{0,18}", producer)
                or int(producer) > 9223372036854775807):
            raise ValueError("Invalid active V2 producer identity")
        exact = inventory[device]
        if (not release.compatible_with_apk(row.get("version"))
                or any(row.get(field) != exact[field] for field in ("version", "source_commit", "build_id"))):
            raise ValueError("Every expected device needs the verified compatible installed identity")
    if witnessed != set(inventory):
        raise ValueError("Expected exact active device inventory")


def check_catalog_witness(source_commit, rows, postgres_major, applied_files):
    """Offline comparison only. Caller must independently obtain the ledger
    and catalog from the approved target in the same read-only snapshot."""
    expected = schema_identity(source_commit)
    reference = json.loads((ROOT / "scripts/v2-catalog-reference.json").read_text())
    query = (ROOT / "scripts/v2-catalog.sql").read_bytes()
    if (type(postgres_major) is not int or postgres_major != reference["postgres_major"]
            or expected["schema_sha256"] != reference["schema_sha256"]
            or hashlib.sha256(query).hexdigest() != reference["catalog_query_sha256"]):
        raise ValueError("Selected V2 schema/catalog reference requires requalification")
    if canonical_bytes(applied_files) != canonical_bytes(expected["files"]):
        raise ValueError("Applied V2 schema ledger differs from selected source order")
    if not isinstance(rows, list) or not rows or len(rows) > 4096:
        raise ValueError("Invalid V2 catalog witness")
    keys = set()
    for row in rows:
        if (not isinstance(row, dict) or set(row) != {"kind", "key", "value"}
                or not isinstance(row["kind"], str) or not isinstance(row["key"], str)):
            raise ValueError("Invalid V2 catalog row")
        key = (row["kind"], row["key"])
        if key in keys:
            raise ValueError("Duplicate V2 catalog object")
        keys.add(key)
    if hashlib.sha256(canonical_bytes(rows)).hexdigest() != reference["catalog_sha256"]:
        raise ValueError("Selected V2 catalog differs from reviewed reference")


def first_cutover_parameters(import_identity):
    """Exact typed arguments from an independently verified local import.
    This does not verify archive contents or prove that a fresh key was issued."""
    fields = ("device_id", "owner_id", "archive_id", "frozen_at",
              "manifest_bytes", "manifest_sha256")
    if not isinstance(import_identity, dict) or set(import_identity) != set(fields):
        raise ValueError("Invalid first-cutover import identity")
    for field in fields[:3]:
        canonical_device_id(import_identity[field])
    stamp = import_identity["frozen_at"]
    if not isinstance(stamp, str) or not re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|\+00(?::00)?)", stamp):
        raise ValueError("Expected exact UTC import freeze timestamp")
    # Validate calendar and clock fields without changing the supplied text.
    datetime.fromisoformat(stamp.replace("Z", "+00:00") + (":00" if stamp.endswith("+00") else ""))
    length = import_identity["manifest_bytes"]
    if type(length) is not int or not 1 <= length <= 262144:
        raise ValueError("Invalid first-cutover manifest length")
    digest = import_identity["manifest_sha256"]
    if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError("Invalid first-cutover manifest digest")
    return tuple(import_identity[field] for field in fields)


def check_first_cutover_witness(rows, phase, import_identity):
    """Check SQL result for the independently verified typed import identity.
    No generic readiness bypass; not deployment/rotation authorization."""
    if phase not in ("staged_revoked", "bound_before_registration"):
        raise ValueError("Unknown first-cutover phase")
    fields = ("identity_matches", "archive_matches", "exact_single_device",
              "no_prior_v2_state", "staged_revoked", "newly_bound",
              "staged_ready", "bound_before_registration")
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        raise ValueError("Expected exactly one first-cutover witness")
    row = rows[0]
    parameters = first_cutover_parameters(import_identity)
    identity_fields = tuple(import_identity.keys())
    if set(row) != set(fields) | set(identity_fields) or any(type(row[field]) is not bool for field in fields):
        raise ValueError("Invalid first-cutover witness fields")
    returned = {field: row[field] for field in identity_fields}
    actual = first_cutover_parameters(returned)
    # Compare equivalent UTC spellings without dropping microsecond precision.
    def normalized(values):
        stamp = values[3]
        instant = datetime.fromisoformat(stamp.replace("Z", "+00:00") + (":00" if stamp.endswith("+00") else ""))
        return (*values[:3], instant, *values[4:])
    if normalized(actual) != normalized(parameters):
        raise ValueError("First-cutover witness import identity mismatch")
    expected = dict.fromkeys(fields, True)
    if phase == "staged_revoked":
        expected.update(newly_bound=False, bound_before_registration=False)
    else:
        expected.update(staged_revoked=False, staged_ready=False)
    if {field: row[field] for field in fields} != expected:
        raise ValueError("First-cutover device or fresh-state witness mismatch")


def check_readiness_witness(release, source_commit, *, phase, catalog_rows,
                            postgres_major, applied_files, import_identity=None,
                            cutover_rows=None, expected=None, agent_rows=None):
    """Validate the offline SQL witness contract for exactly one lifecycle phase.

    The caller must independently establish target/ACL/profile, actual ledger,
    freeze/backup/archive/queue/capacity, credential and rollout prerequisites
    as applicable. This function does not authorize activation, connect to a
    provider, or establish the provenance of externally collected rows.
    """
    release.require_native_package_release()
    if not isinstance(source_commit, str) or not re.fullmatch(r"[a-f0-9]{40}", source_commit):
        raise ValueError("Expected exact release source commit")
    if phase in ("staged_revoked", "bound_before_registration"):
        if expected is not None or agent_rows is not None:
            raise ValueError("First-cutover witness cannot substitute an ordinary inventory")
        first_cutover_parameters(import_identity)
        check_catalog_witness(source_commit, catalog_rows, postgres_major, applied_files)
        check_first_cutover_witness(cutover_rows, phase, import_identity)
    elif phase in ("ordinary", "post_install"):
        if cutover_rows is not None:
            raise ValueError("Accepted telemetry cannot substitute a first-cutover witness")
        if phase == "post_install":
            first_cutover_parameters(import_identity)
            inventory = expected_devices(expected)
            if set(inventory) != {import_identity["device_id"]}:
                raise ValueError("Post-install inventory must match the original imported device")
        elif import_identity is not None:
            raise ValueError("Ordinary readiness does not accept a first-cutover identity")
        check_catalog_witness(source_commit, catalog_rows, postgres_major, applied_files)
        check_agents(release, expected, agent_rows)
    else:
        raise ValueError("Unknown readiness witness phase")


def database_env(uri, project, ca):
    parsed = urlsplit(uri)
    host = parsed.hostname or ""
    user = unquote(parsed.username or "")
    if parsed.scheme not in ("postgres", "postgresql") or parsed.path != "/postgres" or parsed.fragment or parsed.query or parsed.port != 5432:
        raise ValueError("Use a plain direct or session-pooler Postgres URI (port 5432); TLS is configured separately")
    if not ((host == f"db.{project}.supabase.co" and user == "postgres")
            or (re.fullmatch(r"[a-z0-9-]+\.pooler\.supabase\.com", host) and user == f"postgres.{project}")):
        raise ValueError("Database connection does not belong to the deployment project")
    password = unquote(parsed.password or "")
    if not password or any(c in password for c in "\r\n\0"):
        raise ValueError("Database password missing or contains an unsupported character")
    # libpq passfiles escape colons and backslashes. Create a new mode-0600 file
    # in the caller's private temporary directory, never in the source tree.
    passfile = ca.parent / "pgpass"
    def escape(value):
        return value.replace("\\", "\\\\").replace(":", "\\:")
    line = ":".join(escape(v) for v in (host, "5432", "postgres", user, password))
    fd = os.open(passfile, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as file:
        file.write(line + "\n")
    env = {k: v for k, v in os.environ.items() if k in ("PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "SYSTEMROOT")}
    env.update(PGHOST=host, PGUSER=user, PGPASSFILE=str(passfile), PGPORT="5432", PGDATABASE="postgres",
               PGSSLMODE="verify-full", PGSSLROOTCERT=str(ca), PGCONNECT_TIMEOUT="10",
               PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000")
    return env


def main():
    release = ReleaseVersion.parse(os.environ["RELEASE_TAG"])
    # Publication eligibility is not activation readiness. No direct invocation
    # may reach a provider before separately qualified actual cutover gates.
    release.require_official_release()
    release.require_native_package_release()
    # The ordinary-update witness contract above is source preparation only.
    # Exact selected catalog/ledger/ACL, first-cutover prerequisites and
    # post-binding verification must be accepted together before activation.
    # Do not add an empty-device or first-release readiness bypass.
    raise ValueError("Release environment blocked: exact V2 catalog and cutover gates not qualified")


if __name__ == "__main__":
    try:
        main()
    except (KeyError, ValueError, OSError, subprocess.TimeoutExpired):
        # Deliberately suppress untrusted configuration/connection details and credentials.
        import sys
        error = sys.exc_info()[1]
        print(str(error) if isinstance(error, ValueError) and type(error) is ValueError and str(error).startswith(("Release", "Invalid or", "Expected", "Target", "Every", "Production", "Unrecognized", "Use a plain", "Database ", "Read-only")) else "Release environment validation failed; check required settings", file=sys.stderr)
        sys.exit(1)
