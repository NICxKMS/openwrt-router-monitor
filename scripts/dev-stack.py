#!/usr/bin/env python3
"""Start a disposable monitor stack and seed it with a simulated router."""

import argparse
import fcntl
from contextlib import contextmanager, ExitStack
import json
import hashlib
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import tomllib
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
import uuid

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "jidu6111-monitor-dev-"
NETWORK_LABEL = "local.jidu6111.project"


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


HTTP = build_opener(ProxyHandler({}), NoRedirects())


def clean_env():
    return {key: value for key, value in os.environ.items()
            if not key.startswith(("SUPABASE_", "VITE_", "WRANGLER_", "CLOUDFLARE_", "NICX_DEV_"))}


def open_ports(count):
    with ExitStack() as stack:
        sockets = [stack.enter_context(socket.socket()) for _ in range(count)]
        for server in sockets:
            server.bind(("127.0.0.1", 0))
        return [server.getsockname()[1] for server in sockets]


def local_url(port):
    return f"http://127.0.0.1:{port}"


def supabase_config(directory, project, ports, dashboard):
    if (len(ports) != 5 or any(type(port) is not int or not 1024 <= port <= 65535
                               for port in (*ports, dashboard))
            or len(set((*ports, dashboard))) != 6):
        raise ValueError("Expected distinct disposable loopback ports")
    config = (ROOT / "supabase/config.toml").read_text()
    values = {"54321": ports[0], "54322": ports[1], "54320": ports[2]}
    config = re.sub(r"54321|54322|54320", lambda match: str(values[match[0]]), config)
    config = re.sub(r'(?m)^project_id = ".*"$', f'project_id = "{project}"', config)
    config = re.sub(r'(?m)^site_url = ".*"$', f'site_url = "{local_url(dashboard)}"', config)
    config, replacements = re.subn(r'(?m)^schemas = .*$', 'schemas = ["monitor_v2"]', config)
    if replacements != 1:
        raise ValueError("Expected one local API schema configuration")
    config += f"\n[studio]\nport = {ports[3]}\n\n[inbucket]\nport = {ports[4]}\n"
    config += "\n[analytics]\nenabled = false\n"
    parsed = tomllib.loads(config)
    if (parsed.get("project_id") != project
            or parsed.get("api", {}).get("schemas") != ["monitor_v2"]
            or parsed["api"].get("port") != ports[0]
            or parsed.get("db", {}).get("major_version") != 17
            or parsed["db"].get("port") != ports[1]
            or parsed["db"].get("shadow_port") != ports[2]
            or parsed.get("studio", {}).get("port") != ports[3]
            or parsed.get("inbucket", {}).get("port") != ports[4]
            or parsed.get("auth", {}).get("site_url") != local_url(dashboard)
            or parsed["auth"].get("enable_signup") is not False
            or parsed["auth"].get("additional_redirect_urls") != []
            or parsed.get("analytics", {}).get("enabled") is not False):
        raise ValueError("Disposable V2 database configuration differs from reviewed contract")
    # Historical SQL is never an active local V2 migration input.
    selected = ("compact-runtime.sql", "compact-billing.sql", "compact-live.sql",
                "compact-history.sql", "compact-control.sql", "compact-ingest.sql",
                "compact-reclaim.sql")
    lineage = json.loads((ROOT / "tests/database/fixture-lineage.json").read_text())
    if lineage.get("selected_v2") != list(selected):
        raise ValueError("Unexpected selected V2 schema order")
    source = directory / "supabase"
    source.mkdir()
    (source / "config.toml").write_text(config)
    migration_dir = source / "migrations"
    migration_dir.mkdir()
    for index, name in enumerate(selected, 1):
        shutil.copyfile(ROOT / "v2/schema" / name,
                        migration_dir / f"2026120300{index:04d}_{name}")
    return config


def worker_config(database, dashboard):
    return {
        "name": "nicx-monitor-local",
        "main": str(ROOT / "apps/worker/src/index.ts"),
        "compatibility_date": json.loads((ROOT / "apps/worker/wrangler.jsonc").read_text())["compatibility_date"],
        "vars": {"APP_ORIGIN": local_url(dashboard), "SUPABASE_URL": local_url(database),
                 "DEV_LOOPBACK_SUPABASE": "1"},
    }


def request(base, route, payload=None, *, key=None, token=None, profile=None):
    target = urlsplit(base)
    if target.scheme != "http" or target.hostname != "127.0.0.1" or not target.port:
        raise ValueError("The development stack accepts only local endpoints")
    headers = {"Content-Type": "application/json"}
    if key:
        headers["apikey"] = key
    if token:
        headers["Authorization"] = "Bearer " + token
    if profile is not None:
        if profile != "monitor_v2":
            raise ValueError("Expected selected V2 schema")
        headers["Content-Profile"] = profile
        headers["Accept-Profile"] = profile
    data = json.dumps(payload).encode() if payload is not None else None
    with HTTP.open(Request(base + route, data=data, headers=headers), timeout=8) as response:
        return response.read()


def load(base, route, payload=None, **auth):
    return json.loads(request(base, route, payload, **auth))


def modern_backend(status):
    key = status.get("SECRET_KEY")
    if not isinstance(key, str) or not re.fullmatch(r"sb_secret_[A-Za-z0-9_-]+", key):
        raise ValueError("Disposable stack requires a modern Supabase secret key")
    return key


def modern_publishable(status):
    key = status.get("PUBLISHABLE_KEY")
    if not isinstance(key, str) or not re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]+", key):
        raise ValueError("Disposable stack requires a modern Supabase publishable key")
    return key


def seed(api, worker, publishable, backend):
    # This contract is for a disposable synthetic device, never the live
    # same-device migration. Full launcher execution remains unqualified.
    modern_backend({"SECRET_KEY": backend})
    modern_publishable({"PUBLISHABLE_KEY": publishable})
    email = "router-fixture@example.test"
    password = secrets.token_urlsafe(24)
    credentials = {"email": email, "password": password}
    load(api, "/auth/v1/admin/users", {**credentials, "email_confirm": True}, key=backend)
    user = load(api, "/auth/v1/token?grant_type=password", credentials, key=publishable)
    enrollment = load(worker, "/api/v2/enrollment", {"name": "Simulated JIDU6111"}, token=user["access_token"])
    device, boot, producer = (str(uuid.uuid4()) for _ in range(3))
    token = "nxd_" + secrets.token_hex(32)
    router = load(worker, "/api/v2/devices/enroll", {
        "enrollment_token": enrollment["token"], "device_id": device,
        "credential_hash": hashlib.sha256(token.encode("ascii")).hexdigest(),
    })
    if router != {"device_id": device, "protocol_version": 2}:
        raise ValueError("Unexpected V2 enrollment identity")
    registration = {"schema_version": 2, "device_id": device, "boot_id": boot,
                    "producer_id": producer, "uptime_ms": 60000}
    challenge = load(worker, "/api/v2/registration-challenge", registration, token=token)
    registered = load(worker, "/api/v2/register", {**registration, "challenge": challenge["challenge"]}, token=token)
    if (not isinstance(registered, dict) or set(registered) != {"schema_version", "active", "producer_key"}
            or type(registered["schema_version"]) is not int or registered["schema_version"] != 2
            or registered["active"] is not True):
        raise ValueError("Disposable V2 producer did not register")
    producer_key = registered["producer_key"]
    if (not isinstance(producer_key, str) or not re.fullmatch(r"[1-9][0-9]{0,18}", producer_key)
            or int(producer_key) > 9223372036854775807):
        raise ValueError("Invalid disposable V2 producer identity")
    batch_id = str(uuid.uuid4())
    sample = {"stream": "cpu", "seq": 1, "source_ms": 60000, "interval_start_ms": 50000,
              "policy_revision": 1, "observed_at": None, "status": "valid",
              "values": {"cpu_pct": 42, "load1": None}}
    receipt = load(worker, "/api/v2/telemetry", {
        "schema_version": 2, "device_id": device, "boot_id": boot, "producer_id": producer,
        "batch_id": batch_id, "sent_uptime_ms": 60000, "items": [sample],
    }, token=token)
    if receipt != {"schema_version": 2, "device_id": device, "batch_id": batch_id,
                   "items": [{"stream": "cpu", "seq": 1, "status": "stored"}]}:
        raise ValueError("The disposable V2 API did not store the exact observation")
    overview = load(api, "/rest/v1/rpc/owner_overview", {"p_device": device},
                    key=publishable, token=user["access_token"], profile="monitor_v2")
    live = overview.get("live") or {}
    cpu = (live.get("summary") or {}).get("cpu") or {}
    if (overview.get("device_id") != device or live.get("active_producer_key") != producer_key
            or cpu.get("producer_key") != producer_key
            or (cpu.get("values") or {}).get("cpu_pct") != 42):
        raise ValueError("The test owner could not read the accepted V2 observation")
    return email, password


def check_v2_health(body):
    """Protocol liveness only; the seed separately verifies stored telemetry."""
    try:
        value = json.loads(body)
    except (ValueError, UnicodeError):
        raise ValueError("Invalid disposable V2 health response") from None
    if (not isinstance(value, dict) or set(value) != {"ok", "schema_version"}
            or value["ok"] is not True or type(value["schema_version"]) is not int
            or value["schema_version"] != 2):
        raise ValueError("Invalid disposable V2 health response")


def ready(process, url, route):
    deadline = time.monotonic() + 30
    while process.poll() is None and time.monotonic() < deadline:
        try:
            body = request(url, route)
            if route == "/api/v2/health":
                check_v2_health(body)
            return
        except URLError:
            time.sleep(0.25)
    raise RuntimeError(f"Development service failed to start at {url}")


def group_members(group):
    for entry in Path("/proc").iterdir():
        if not entry.name.isdecimal():
            continue
        try:
            fields = (entry / "stat").read_text().rsplit(")", 1)[1].split()
        except (OSError, IndexError):
            continue
        if fields[0] != "Z" and fields[2:4] == [str(group), str(group)]:
            yield entry


def stop_group(group):
    for sig, seconds in ((signal.SIGTERM, 8), (signal.SIGKILL, 2)):
        if not any(group_members(group)):
            return True
        try:
            os.killpg(group, sig)
        except ProcessLookupError:
            return True
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if not any(group_members(group)):
                return True
            time.sleep(0.05)
    return not any(group_members(group))


def stop_process(process):
    stopped = stop_group(process.pid)
    process.poll()
    return stopped


def remove_owned_network(project, env):
    networks = subprocess.check_output(
        ["docker", "network", "ls", "--filter", f"label={NETWORK_LABEL}={project}", "--format", "{{.Name}}"],
        env=env, text=True, timeout=10,
    ).splitlines()
    if project in networks:
        subprocess.run(["docker", "network", "rm", project], env=env, check=True, timeout=10)


def verify_loopback_ports(project, env):
    containers = subprocess.check_output(
        ["docker", "ps", "--filter", f"network={project}", "--format", "{{.ID}}"], env=env, text=True, timeout=10,
    ).split()
    if not containers:
        raise ValueError("Docker did not report containers in the Supabase loopback network")
    details = json.loads(subprocess.check_output(
        ["docker", "inspect", *containers], env=env, timeout=10,
    ))
    bindings = [
        binding for container in details
        for port in (container["NetworkSettings"].get("Ports") or {}).values()
        for binding in port or ()
    ]
    if not bindings or any(binding.get("HostIp") != "127.0.0.1" for binding in bindings):
        raise ValueError("Docker published a Supabase service outside 127.0.0.1 or did not report its binding")


def stop_database(directory, project, env):
    try:
        if (directory / "supabase/config.toml").is_file():
            result = subprocess.run(
                ["supabase", "--workdir", str(directory), "stop", "--project-id", project, "--no-backup"],
                env=env, check=False, timeout=45,
            )
            if result.returncode:
                return False
        remove_owned_network(project, env)
        return True
    except (OSError, subprocess.SubprocessError):
        return False


def start_time(pid):
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[19]
    except (OSError, IndexError):
        return None


def publish_processes(directory, processes):
    path = directory / "processes.json"
    temporary = directory / "processes.tmp"
    temporary.write_text(json.dumps([[process.pid, start_time(process.pid)] for process in processes]))
    temporary.replace(path)


def group_has_session(group, directory):
    marker = os.fsencode(f"NICX_DEV_SESSION={directory}")
    for entry in group_members(group):
        try:
            if marker in (entry / "environ").read_bytes().split(b"\0"):
                return True
        except OSError:
            continue
    return False


def stop_recorded_groups(directory):
    path = directory / "processes.json"
    if not path.exists():
        return True
    stopped = True
    for group, recorded_start in json.loads(path.read_text()):
        launcher_matches = recorded_start and start_time(group) == recorded_start
        if (launcher_matches or group_has_session(group, directory)) and not stop_group(group):
            stopped = False
    return stopped


def stop_session(directory, project, env):
    groups_stopped = stop_recorded_groups(directory)
    database_stopped = stop_database(directory, project, env)
    if groups_stopped and database_stopped:
        shutil.rmtree(directory)
        return True
    return False


def reap_abandoned(env):
    for directory in Path(tempfile.gettempdir()).glob(PREFIX + "*"):
        if directory.is_symlink() or not directory.is_dir():
            continue
        identity = directory.stat()
        if identity.st_uid != os.getuid() or identity.st_mode & 0o077:
            continue
        try:
            with os.fdopen(os.open(directory / "lock", os.O_RDONLY | os.O_NOFOLLOW)) as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                project = (directory / "project-id").read_text()
                if not re.fullmatch(r"jidu-dev-[0-9a-f]{12}", project):
                    continue
                if not stop_session(directory, project, env):
                    raise RuntimeError(f"Could not remove abandoned local stack {project}")
        except (BlockingIOError, FileNotFoundError):
            continue


@contextmanager
def session_directory(env):
    directory = Path(tempfile.mkdtemp(prefix=PREFIX))
    project = "jidu-dev-" + uuid.uuid4().hex[:12]
    with (directory / "lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        (directory / "project-id").write_text(project)
        try:
            yield directory, project
        finally:
            if not stop_session(directory, project, env):
                raise RuntimeError(f"Could not remove local stack {project}. Retry with --cleanup")


def start(check, cleanup):
    # Preserve the release qualification boundary. Source-only and mocked
    # tests do not establish safe full-stack startup. No alternate launch
    # flag or environment override is provided.
    if not cleanup:
        raise RuntimeError("Full V2 development launcher is not yet qualified")
    for command in ("docker", "supabase", "pnpm"):
        if not shutil.which(command):
            raise RuntimeError(f"Install {command} for the disposable monitoring stack")
    env = clean_env()
    engine = subprocess.check_output(["docker", "info", "--format", "{{.ServerVersion}}"],
                                     env=env, text=True, timeout=10).strip()
    reap_abandoned(env)
    if cleanup:
        return
    major = re.match(r"([0-9]+)\.", engine)
    if not major or int(major[1]) < 28:
        raise RuntimeError("Docker Engine 28 or newer is required to isolate published localhost ports")
    help_text = subprocess.check_output(["supabase", "start", "--help"], env=env, text=True, timeout=10)
    if "--network-id" not in help_text:
        raise RuntimeError("Install a Supabase CLI version that supports supabase start --network-id")
    with session_directory(env) as (directory, project):
        env["NICX_DEV_SESSION"] = str(directory)
        env["WRANGLER_LOG_PATH"] = str(directory / "wrangler-logs")
        env["WRANGLER_SEND_METRICS"] = "false"
        db_ports = open_ports(7)
        worker_port, dashboard_port = db_ports[5:]
        supabase_config(directory, project, db_ports[:5], dashboard_port)
        cli = ["supabase", "--workdir", str(directory)]
        processes = []
        try:
            print("Starting a disposable Supabase instance.", flush=True)
            subprocess.run([
                "docker", "network", "create", "--driver", "bridge",
                "--opt", "com.docker.network.bridge.host_binding_ipv4=127.0.0.1",
                "--label", f"{NETWORK_LABEL}={project}", project,
            ], env=env, check=True, stdout=subprocess.DEVNULL, timeout=15)
            subprocess.run([*cli, "start", "--network-id", project], env=env,
                           check=True, stdout=subprocess.DEVNULL)
            verify_loopback_ports(project, env)
            status = json.loads(subprocess.check_output([*cli, "status", "--output", "json"], env=env))
            origin = urlsplit(status["API_URL"])
            if origin.hostname not in {"localhost", "127.0.0.1"} or origin.port != db_ports[0]:
                raise ValueError("Supabase did not report the isolated loopback instance")
            publishable = modern_publishable(status)
            backend = modern_backend(status)
            config = worker_config(db_ports[0], dashboard_port)
            worker_config_file = directory / "wrangler.json"
            worker_env = directory / "worker.env"
            worker_config_file.write_text(json.dumps(config))
            worker_env.write_text(f"SUPABASE_SECRET_KEY={backend}\n")
            worker_env.chmod(0o600)
            worker = subprocess.Popen([
                "pnpm", "--filter", "@nicx/worker", "exec", "wrangler", "dev", "--local",
                "--config", str(worker_config_file), "--env-file", str(worker_env),
                "--ip", "127.0.0.1", "--port", str(worker_port),
                "--persist-to", str(directory / "worker-state"),
            ], cwd=ROOT, env=env, start_new_session=True)
            processes.append(worker)
            publish_processes(directory, processes)
            ready(worker, local_url(worker_port), "/api/v2/health")
            email, password = seed(local_url(db_ports[0]), local_url(worker_port), publishable, backend)
            dashboard = subprocess.Popen([
                "pnpm", "--filter", "@nicx/dashboard", "dev", "--host", "127.0.0.1",
                "--port", str(dashboard_port), "--strictPort",
            ], cwd=ROOT, env={
                **env, "VITE_SUPABASE_URL": local_url(db_ports[0]), "VITE_SUPABASE_ANON_KEY": publishable,
                "VITE_API_URL": local_url(worker_port), "NICX_DEV_ENV_DIR": str(directory),
                "VITE_NICX_DEV_LOOPBACK": "1",
            }, start_new_session=True)
            processes.append(dashboard)
            publish_processes(directory, processes)
            ready(dashboard, local_url(dashboard_port), "/")
            if check:
                subprocess.run(["node", "tests/browser/development-smoke.mjs"], cwd=ROOT, env={
                    **env, "NICX_DEV_DASHBOARD": local_url(dashboard_port),
                    "NICX_DEV_FIXTURE_EMAIL": email, "NICX_DEV_FIXTURE_PASSWORD": password,
                }, check=True, timeout=45)
                print("The dashboard displayed the simulated router after owner sign-in.", flush=True)
            else:
                print("The local database accepted the simulated router sample.", flush=True)
                print(f"Dashboard {local_url(dashboard_port)}\nFixture email {email}\nFixture password {password}",
                      flush=True)
                print("Press Ctrl+C to stop and remove this session.", flush=True)
                while all(process.poll() is None for process in processes):
                    time.sleep(0.5)
                raise RuntimeError("A monitoring development service stopped unexpectedly")
        finally:
            for process in reversed(processes):
                stop_process(process)


def interrupted(_signal, _frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify the sample and stop as soon as the dashboard is ready")
    parser.add_argument("--cleanup", action="store_true", help="Remove abandoned sessions owned by this tool")
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, interrupted)
    try:
        start(args.check, args.cleanup)
    except KeyboardInterrupt:
        return 0
    except (RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        print(f"Monitoring development stack: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
