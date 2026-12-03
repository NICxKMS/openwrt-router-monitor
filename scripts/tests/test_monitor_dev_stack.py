import fcntl
import importlib.util
import os
import signal
import subprocess
import sys
import time
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


MODULE = Path(__file__).resolve().parents[1] / "dev-stack.py"
spec = importlib.util.spec_from_file_location("dev_stack", MODULE)
stack = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stack)


class DevStackTest(unittest.TestCase):
    def test_database_and_worker_config_is_session_local(self):
        with tempfile.TemporaryDirectory() as directory:
            scratch = Path(directory)
            config = stack.supabase_config(scratch, "jidu-dev-random", (44001, 44002, 44003, 44004, 44005), 44006)
            self.assertIn('project_id = "jidu-dev-random"', config)
            self.assertIn("port = 44001", config)
            self.assertIn('site_url = "http://127.0.0.1:44006"', config)
            self.assertNotIn("54321", config)
            self.assertIn('schemas = ["monitor_v2"]', config)
            selected = stack.json.loads((stack.ROOT / "tests/database/fixture-lineage.json").read_text())["selected_v2"]
            migrations = sorted((scratch / "supabase/migrations").glob("*.sql"))
            self.assertEqual(len(migrations), 7)
            for path, name in zip(migrations, selected):
                self.assertEqual(path.read_bytes(), (stack.ROOT / "v2/schema" / name).read_bytes())
            worker = stack.worker_config(44001, 44006)
            self.assertEqual(worker["vars"]["SUPABASE_URL"], "http://127.0.0.1:44001")
            self.assertEqual(worker["vars"]["DEV_LOOPBACK_SUPABASE"], "1")
            self.assertNotIn("routes", worker)
            self.assertNotIn("account_id", worker)
            self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", worker["vars"])

    def test_database_config_rejects_drift_before_writing_local_files(self):
        base = (stack.ROOT / "supabase/config.toml").read_text()
        ports = (44001, 44002, 44003, 44004, 44005)
        for before, after in (("major_version = 17", "major_version = 16"),
                              ("enable_signup = false", "enable_signup = true"),
                              ("additional_redirect_urls = []", 'additional_redirect_urls = ["https://fixture.invalid"]'),
                              ("shadow_port = 54320", "shadow_port = 12345")):
            with self.subTest(field=before), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                (root / "supabase").mkdir()
                (root / "supabase/config.toml").write_text(base.replace(before, after))
                scratch = root / "session"
                scratch.mkdir()
                with patch.object(stack, "ROOT", root):
                    with self.assertRaisesRegex(ValueError, "differs from reviewed contract"):
                        stack.supabase_config(scratch, "jidu-dev-random", ports, 44006)
                self.assertFalse((scratch / "supabase").exists())
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for bad in (ports[:4], (*ports[:4], ports[0]), (*ports[:4], True)):
                with self.assertRaisesRegex(ValueError, "distinct disposable loopback ports"):
                    stack.supabase_config(root, "jidu-dev-random", bad, 44006)
            with self.assertRaisesRegex(ValueError, "distinct disposable loopback ports"):
                stack.supabase_config(root, "jidu-dev-random", ports, ports[0])
            self.assertFalse((root / "supabase").exists())

    def test_failed_cleanup_retains_owned_session_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            for groups, database in ((False, True), (True, False), (False, False)):
                with self.subTest(groups=groups, database=database):
                    session = Path(directory) / "session"
                    session.mkdir(exist_ok=True)
                    (session / "project-id").write_text("jidu-dev-abcd1234abcd")
                    with patch.object(stack, "stop_recorded_groups", return_value=groups), \
                         patch.object(stack, "stop_database", return_value=database), \
                         patch.object(stack.subprocess, "run") as process:
                        self.assertFalse(stack.stop_session(session, "jidu-dev-abcd1234abcd", {}))
                        process.assert_not_called()
                    self.assertEqual((session / "project-id").read_text(), "jidu-dev-abcd1234abcd")

    def test_modern_key_required_and_legacy_launcher_remains_blocked(self):
        self.assertEqual(stack.modern_backend({"SECRET_KEY": "sb_secret_fixture"}), "sb_secret_fixture")
        for value in ({}, {"SERVICE_ROLE_KEY": "fixture.jwt"}, {"SECRET_KEY": "fixture.jwt"}):
            with self.assertRaisesRegex(ValueError, "modern Supabase"):
                stack.modern_backend(value)
        self.assertEqual(stack.modern_publishable({"PUBLISHABLE_KEY": "sb_publishable_fixture"}), "sb_publishable_fixture")
        for value in ({}, {"ANON_KEY": "fixture.jwt"}, {"PUBLISHABLE_KEY": "fixture.jwt"}):
            with self.assertRaisesRegex(ValueError, "modern Supabase"):
                stack.modern_publishable(value)
        # Mock all external command boundaries; never run full startup.
        with patch.object(stack.shutil, "which") as which, patch.object(stack.subprocess, "run") as run:
            with self.assertRaisesRegex(RuntimeError, "not yet qualified"):
                stack.start(False, False)
            which.assert_not_called()
            run.assert_not_called()

    def test_synthetic_seed_contract_with_mocked_responses_only(self):
        for corrupt in (None, "enroll", "receipt", "overview", "producer_missing", "producer_zero", "producer_overflow", "producer_numeric", "schema_float"):
            with self.subTest(corrupt=corrupt):
                api = "http://127.0.0.1:44001"
                worker = "http://127.0.0.1:44002"
                saved = {}
                paths = []
                def reply(base, route, payload, **auth):
                    paths.append(route)
                    self.assertEqual(base, api if route.startswith(("/auth/", "/rest/")) else worker)
                    if route == "/auth/v1/admin/users":
                        self.assertEqual(auth, {"key": "sb_secret_fixture"})
                        return {}
                    if route == "/auth/v1/token?grant_type=password":
                        self.assertEqual(auth, {"key": "sb_publishable_fixture"})
                        return {"access_token": "fixture.owner.jwt"}
                    if route == "/api/v2/enrollment":
                        self.assertEqual(auth, {"token": "fixture.owner.jwt"})
                        return {"token": "nxe_" + "a"*64}
                    if route == "/api/v2/devices/enroll":
                        saved["device"] = payload["device_id"]
                        saved["hash"] = payload["credential_hash"]
                        return {"device_id": "wrong" if corrupt == "enroll" else saved["device"], "protocol_version": 2}
                    if route == "/api/v2/registration-challenge":
                        saved["registration"] = payload
                        saved["device_auth"] = dict(auth)
                        self.assertEqual(stack.hashlib.sha256(auth["token"].encode()).hexdigest(), saved["hash"])
                        return {"challenge": "00000000-0000-4000-8000-000000000001"}
                    if route == "/api/v2/register":
                        self.assertEqual(auth, saved["device_auth"])
                        self.assertEqual({k:v for k,v in payload.items() if k != "challenge"}, saved["registration"])
                        result = {"schema_version": 2, "active": True, "producer_key": "42"}
                        if corrupt == "producer_missing":
                            del result["producer_key"]
                        elif corrupt == "producer_zero":
                            result["producer_key"] = "0"
                        elif corrupt == "producer_overflow":
                            result["producer_key"] = "9223372036854775808"
                        elif corrupt == "producer_numeric":
                            result["producer_key"] = 42
                        elif corrupt == "schema_float":
                            result["schema_version"] = 2.0
                        return result
                    if route == "/api/v2/telemetry":
                        self.assertEqual(auth, saved["device_auth"])
                        self.assertEqual(payload["producer_id"], saved["registration"]["producer_id"])
                        self.assertEqual(payload["items"][0]["values"]["cpu_pct"], 42)
                        return {"schema_version":2, "device_id":saved["device"], "batch_id":payload["batch_id"],
                                "items":[{"stream":"cpu", "seq":1, "status":"duplicate" if corrupt == "receipt" else "stored"}]}
                    if route == "/rest/v1/rpc/owner_overview":
                        self.assertEqual(auth, {"key":"sb_publishable_fixture", "token":"fixture.owner.jwt", "profile":"monitor_v2"})
                        self.assertEqual(payload, {"p_device":saved["device"]})
                        return {"device_id":saved["device"], "live":{"active_producer_key":"42",
                                "summary":{"cpu":{"producer_key":"42", "values":{"cpu_pct":0 if corrupt == "overview" else 42}}}}}
                    self.fail("Unexpected mocked request")
                with patch.object(stack, "load", side_effect=reply), patch.object(stack.HTTP, "open") as network:
                    if corrupt:
                        with self.assertRaises(ValueError):
                            stack.seed(api, worker, "sb_publishable_fixture", "sb_secret_fixture")
                    else:
                        email, password = stack.seed(api, worker, "sb_publishable_fixture", "sb_secret_fixture")
                        self.assertEqual(email, "router-fixture@example.test")
                        self.assertTrue(password)
                        self.assertEqual(len(paths), 8)
                    network.assert_not_called()
                    if corrupt in ("producer_missing", "producer_zero", "producer_overflow", "producer_numeric", "schema_float"):
                        self.assertEqual(paths[-1], "/api/v2/register")
                        self.assertNotIn("/api/v2/telemetry", paths)

    def test_v2_health_requires_exact_protocol_liveness_without_network(self):
        from unittest.mock import Mock
        process = Mock()
        process.poll.return_value = None
        url = "http://127.0.0.1:44001"
        valid = b'{"ok":true,"schema_version":2}'
        invalid = (b'{}', b'{"ok":true}', b'{"ok":true,"schema_version":1}',
                   b'{"ok":1,"schema_version":2}', b'{"ok":true,"schema_version":2.0}',
                   b'{"ok":true,"schema_version":2,"extra":null}', b"<html>", b"null")
        with patch.object(stack.HTTP, "open") as network:
            for payload in (valid, *invalid):
                with self.subTest(payload=payload), patch.object(stack, "request", return_value=payload) as request:
                    if payload == valid:
                        stack.ready(process, url, "/api/v2/health")
                    else:
                        with self.assertRaisesRegex(ValueError, "Invalid disposable V2 health"):
                            stack.ready(process, url, "/api/v2/health")
                    request.assert_called_once_with(url, "/api/v2/health")
            network.assert_not_called()

    def test_cleanup_stops_a_service_after_its_launcher_exits(self):
        launcher = subprocess.Popen([
            sys.executable, "-c",
            "import subprocess,sys; print(subprocess.Popen([sys.executable, '-c', "
            "'import time; time.sleep(30)'], stdout=subprocess.DEVNULL).pid)",
        ], start_new_session=True, stdout=subprocess.PIPE, text=True)
        pid = int(launcher.communicate(timeout=5)[0])
        self.assertEqual(launcher.returncode, 0)
        def running():
            try:
                return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] != "Z"
            except (FileNotFoundError, ProcessLookupError):
                return False
        try:
            self.assertTrue(running())
            stack.stop_process(launcher)
            until = time.monotonic() + 2
            while running() and time.monotonic() < until:
                time.sleep(0.05)
            self.assertFalse(running())
        finally:
            try:
                os.killpg(launcher.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass

    def test_rejects_any_non_loopback_published_supabase_service(self):
        local = {"NetworkSettings": {"Ports": {"8000/tcp": [{"HostIp": "127.0.0.1"}]}}}
        wildcard = {"NetworkSettings": {"Ports": {"5432/tcp": [{"HostIp": "0.0.0.0"}]}}}
        with patch.object(stack.subprocess, "check_output", side_effect=["a", "[%s]" % stack.json.dumps(local)]):
            stack.verify_loopback_ports("jidu-dev-test", {})
        with patch.object(stack.subprocess, "check_output", side_effect=[
            "a b", stack.json.dumps([local, wildcard]),
        ]):
            with self.assertRaisesRegex(ValueError, "outside 127"):
                stack.verify_loopback_ports("jidu-dev-test", {})

    def test_cleanup_preserves_active_sessions(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            active, stale, foreign = [
                root / name for name in (stack.PREFIX + "active", stack.PREFIX + "stale", "foreign")
            ]
            for path in (active, stale, foreign):
                path.mkdir(mode=0o700)
                (path / "lock").touch()
                (path / "project-id").write_text("jidu-dev-abcd1234abcd")
            with (active / "lock").open() as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                with patch.object(stack.tempfile, "gettempdir", return_value=directory), \
                     patch.object(stack, "stop_database", return_value=True) as stop:
                    stack.reap_abandoned({})
                    stop.assert_called_once_with(stale, "jidu-dev-abcd1234abcd", {})
            self.assertTrue(active.exists())
            self.assertFalse(stale.exists())
            self.assertTrue(foreign.exists())

    def test_environment_discards_host_credentials(self):
        with patch.dict(stack.os.environ, {
            "SUPABASE_ACCESS_TOKEN": "private",
            "VITE_SUPABASE_URL": "https://production",
            "WRANGLER_ENV": "production",
            "CLOUDFLARE_API_TOKEN": "private",
        }):
            self.assertFalse(any(key in stack.clean_env() for key in (
                "SUPABASE_ACCESS_TOKEN", "VITE_SUPABASE_URL", "WRANGLER_ENV", "CLOUDFLARE_API_TOKEN",
            )))


if __name__ == "__main__":
    unittest.main()
