#!/usr/bin/env python3
"""V2 deployment readiness contracts; live entrypoint remains fenced."""
import json
import uuid
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import unquote, urlsplit
from release_version import ReleaseVersion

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
    # A direct invocation must not reach any provider while the official
    # release is fenced, for either the retired major or V2.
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
