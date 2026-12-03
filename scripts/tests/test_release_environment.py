import importlib.util
import sys
import tempfile
import os
from unittest.mock import patch
import unittest
from pathlib import Path
from scripts.release_version import ReleaseVersion

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
spec = importlib.util.spec_from_file_location("release_environment", Path(__file__).resolve().parents[1] / "release-environment.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class ReleaseEnvironmentTest(unittest.TestCase):
    def test_native_release_blocked_before_hosted_access(self):
        for tag in ("v2.0.0", "v2.0.0-beta.1"):
            with self.subTest(tag=tag), patch.dict(os.environ, {"RELEASE_TAG": tag}, clear=True), \
                    patch.object(gate, "database_state") as state, patch("urllib.request.build_opener") as opener:
                with self.assertRaisesRegex(ValueError, "native V2 web bundle"):
                    gate.main()
                state.assert_not_called()
                opener.assert_not_called()

    def test_mixed_patches_allowed(self):
        release = ReleaseVersion.parse("v1.1.5")
        gate.check_agents(release, [{"version": v, "fresh": True} for v in ["1.1.2-r1", "1.1.7-r1", "1.1.0_beta4-r1"]])

    def test_different_series_or_unverified_router_blocks(self):
        release = ReleaseVersion.parse("v1.1.5")
        for device in [{"version":"1.2.0-r1","fresh":True}, {"version":None,"fresh":True}, {"version":"1.1.0-r1","fresh":False}]:
            with self.assertRaises(ValueError):
                gate.check_agents(release, [device])
        with self.assertRaises(ValueError):
            gate.check_agents(release, [])
        gate.check_agents(ReleaseVersion.parse("v1.2.0-beta.1"), [])

    def test_beta_frozen_devices_without_credentials_are_not_live_agents(self):
        beta = ReleaseVersion.parse("v1.1.5-beta.1")
        snapshot = {"version": "1.0.0-r1", "fresh": False, "has_credential": False}
        gate.check_agents(beta, [snapshot])
        with self.assertRaises(ValueError):
            gate.check_agents(beta, [{**snapshot, "has_credential": True}])
        with self.assertRaises(ValueError):
            gate.check_agents(ReleaseVersion.parse("v1.1.5"), [snapshot])

    def test_schema_history_uses_verified_legacy_aliases(self):
        paths = ["202611250001_core", "20261129172712_historical_billing_as_of"]
        rows = [{"version":"20261125074027","name":"nicx_monitor_core"}, {"version":"20261129172712","name":"historical_billing_as_of"}]
        gate.check_schema(paths, rows)
        with self.assertRaises(ValueError):
            gate.check_schema(paths, rows[:1])

    def test_cross_project_and_unsafe_connection_rejected(self):
        project = "abcdefghijklmnopqrst"
        prefix = f"postgresql://postgres.{project}:password@aws-0-example.pooler.supabase.com:5432/postgres"
        with tempfile.TemporaryDirectory() as directory:
            ca = Path(directory) / "root.crt"
            with patch.dict(os.environ, {"SUPABASE_DB_URL": prefix, "SUPABASE_SECRET_KEY": "fixture", "PGPASSWORD": "ambient"}):
                env = gate.database_env(prefix.replace(":password@", ":pa%3Ass%5Cword@"), project, ca)
            self.assertEqual(env["PGSSLMODE"], "verify-full")
            self.assertNotIn("PGPASSWORD", env)
            self.assertNotIn("SUPABASE_DB_URL", env)
            self.assertNotIn("SUPABASE_SECRET_KEY", env)
            passfile = Path(env["PGPASSFILE"])
            self.assertEqual(passfile.stat().st_mode & 0o777, 0o600)
            self.assertTrue(passfile.read_text().endswith("pa" + chr(92) + ":ss" + chr(92)*2 + "word" + chr(10)))
            for uri in (prefix + "?sslmode=disable", prefix.replace(project,"zyxwvutsrqponmlkjihg"), prefix.replace(":5432",":6543"), prefix.replace("password","bad%0Apass")):
                with self.assertRaises(ValueError):
                    gate.database_env(uri, project, ca)
