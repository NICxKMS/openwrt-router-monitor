#!/usr/bin/env python3
"""Read-only deployment preflight: target identity, schema, and installed agent series."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import unquote, urlsplit
from urllib.request import Request
from release_version import ReleaseVersion

ROOT = Path(__file__).resolve().parents[1]


def check_agents(release, devices):
    if release.channel == "beta":
        # Imported snapshots deliberately have no credentials and cannot send.
        devices = [device for device in devices if device.get("has_credential") is not False]
    if release.channel == "stable" and not devices:
        raise ValueError("Production requires accepted telemetry from an installed router")
    for device in devices:
        if not device["fresh"] or not release.compatible_with_apk(device.get("version")):
            raise ValueError(f"Every active router needs fresh telemetry from compatibility series {release.series}")


def check_schema(paths, rows):
    # The first deployments used hosted migration names rather than local timestamps.
    actual = set()
    for row in rows:
        name = row["name"] or ""
        version = row["version"]
        matches = [
            p for p in paths if version == p.split("_", 1)[0]
            or name == "nicx_" + p
            or (p.split("_", 1)[0] in {f"20261125000{i}" for i in range(1, 7)}
                and name == "nicx_monitor_" + p.split("_", 1)[1])
        ]
        if len(matches) != 1 or matches[0] in actual:
            raise ValueError("Unrecognized or duplicate migration history; verify the target schema")
        actual.add(matches[0])
    if actual != set(paths):
        raise ValueError("Target database schema differs from the release; apply and verify required migrations separately")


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


def database_state(env):
    sql = """
    select jsonb_build_object(
      'migrations',(select coalesce(jsonb_agg(jsonb_build_object('version',version,'name',name)),'[]') from supabase_migrations.schema_migrations),
      'devices',(select coalesce(jsonb_agg(jsonb_build_object(
        'version',b.inventory->>'agent_version',
        'has_credential',exists(select 1 from private.device_credentials c where c.device_id=d.id),
        'fresh',exists(select 1 from public.device_latest l join public.metric_samples s
          on s.device_id=l.device_id and s.boot_id=l.boot_id and s.seq=l.seq
          where l.device_id=d.id and l.boot_id=d.last_boot_id
            and s.received_at>=now()-interval '10 minutes'
            and s.effective_at between now()-interval '10 minutes' and now()+interval '5 minutes')
      )),'[]') from public.devices d left join public.boot_sessions b
      on b.device_id=d.id and b.boot_id=d.last_boot_id where d.revoked_at is null));
    """
    result = subprocess.run(["psql", "-X", "-w", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql],
                            env=env, capture_output=True, text=True, timeout=30)
    if result.returncode:
        raise ValueError("Read-only database preflight failed; check TLS, credentials and schema")
    return json.loads(result.stdout)


def main():
    release = ReleaseVersion.parse(os.environ["RELEASE_TAG"])
    release.require_legacy_web_release()
    if release.channel != os.environ["CHANNEL"]:
        raise ValueError("Release and deployment channel mismatch")
    config = json.loads((ROOT / "apps/worker/wrangler.jsonc").read_text())
    target = config if release.channel == "stable" else config["previews"]
    url = target["vars"]["SUPABASE_URL"]
    project = urlsplit(url).hostname.split(".")[0]
    if not re.fullmatch(r"https://[a-z0-9]{20}\.supabase\.co", url) or (release.channel == "beta" and url == config["vars"]["SUPABASE_URL"]):
        raise ValueError("Invalid or non-isolated database target")
    dashboard = Path(os.environ["RUNNER_TEMP"]) / "bundle/dashboard"
    javascript = list(dashboard.rglob("*.js"))
    other_url = (config["previews"] if release.channel == "stable" else config)["vars"]["SUPABASE_URL"]
    if not any(url.encode() in p.read_bytes() for p in javascript) or any(other_url.encode() in p.read_bytes() for p in javascript):
        raise ValueError("Release dashboard database target mismatch")
    fingerprint = (Path(os.environ["RUNNER_TEMP"]) / "release/SIGNING_KEY_SHA256").read_text().strip()
    if fingerprint != os.environ.get("SIGNING_KEY_SHA256"):
        raise ValueError("Release signing fingerprint does not match trusted firmware key")
    key = os.environ.get("SUPABASE_SECRET_KEY", "")
    if not re.fullmatch(r"sb_secret_[A-Za-z0-9_-]+", key):
        raise ValueError("Expected a target-project secret key")
    # No redirects: avoid forwarding credentials to a different host.
    from urllib.request import build_opener, HTTPRedirectHandler
    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    try:
        with build_opener(NoRedirect()).open(Request(url + "/rest/v1/devices?select=id&limit=0", headers={"apikey": key}), timeout=15) as response:
            if response.status != 200:
                raise ValueError("Target API credential check failed")
    except OSError:
        raise ValueError("Target API credential check failed") from None
    with tempfile.TemporaryDirectory() as scratch:
        ca = Path(scratch) / "root.crt"
        ca.write_text(os.environ["SUPABASE_DB_CA"])
        state = database_state(database_env(os.environ["SUPABASE_DB_URL"], project, ca))
    check_schema([p.stem for p in sorted((ROOT / "supabase/migrations").glob("*.sql"))], state["migrations"])
    check_agents(release, state["devices"])
    print(f"Verified {release.channel} schema and {len(state['devices'])} active router(s) for series {release.series}; exact PATCH equality is not required")


if __name__ == "__main__":
    try:
        main()
    except (KeyError, ValueError, OSError, subprocess.TimeoutExpired):
        # Deliberately suppress untrusted configuration/connection details and credentials.
        import sys
        error = sys.exc_info()[1]
        print(str(error) if isinstance(error, ValueError) and type(error) is ValueError and str(error).startswith(("Release", "Invalid or", "Expected", "Target", "Every", "Production", "Unrecognized", "Use a plain", "Database ", "Read-only")) else "Release environment validation failed; check required settings", file=sys.stderr)
        sys.exit(1)
