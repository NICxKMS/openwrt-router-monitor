import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

path = Path(__file__).resolve().parents[1] / "preview-config.py"
spec = importlib.util.spec_from_file_location("preview_config", path)
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)


class PreviewConfigTest(unittest.TestCase):
    def setUp(self):
        self.config = json.loads((preview.ROOT / "apps/worker/wrangler.jsonc").read_text())

    def test_distinct_native_bindings(self):
        self.assertEqual(preview.validate(self.config), preview.PREVIEW_ORIGIN)
        for field in ("SUPABASE_URL", "APP_ORIGIN"):
            invalid = copy.deepcopy(self.config)
            invalid["previews"]["vars"][field] = invalid["vars"][field]
            with self.assertRaises(ValueError):
                preview.validate(invalid)
        invalid = copy.deepcopy(self.config)
        invalid["previews"]["ratelimits"] = invalid["ratelimits"]
        with self.assertRaises(ValueError):
            preview.validate(invalid)

    def test_exact_release_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "worker.js").write_text("export default {};")
            (root / "dashboard").mkdir()
            (root / "dashboard/index.html").write_text("fixture")
            result = preview.bundle_config(self.config, root)
            self.assertTrue(result["no_bundle"])
            self.assertEqual(result["main"], str(root / "worker.js"))
            self.assertEqual(result["assets"]["directory"], str(root / "dashboard"))
            self.assertEqual(result["previews"], self.config["previews"])
            self.assertEqual(result["vars"], self.config["previews"]["vars"])
            self.assertEqual(result["ratelimits"], self.config["previews"]["ratelimits"])
            self.assertNotIn("routes", result)
            self.assertNotIn("triggers", result)
            self.assertNotIn("env", result)
            self.assertEqual(self.config["main"], "src/index.ts")

    def test_reject_legacy_environment_or_cron(self):
        invalid = copy.deepcopy(self.config)
        invalid["env"] = {"beta": {}}
        with self.assertRaises(ValueError):
            preview.validate(invalid)
        invalid = copy.deepcopy(self.config)
        invalid["previews"]["triggers"] = {"crons": ["*/5 * * * *"]}
        with self.assertRaises(ValueError):
            preview.validate(invalid)


    def test_legacy_configuration_is_rejected(self):
        for where in ("production", "preview", "both"):
            invalid = copy.deepcopy(self.config)
            if where in ("production", "both"):
                invalid["vars"]["DATABASE_CRON_OWNS_MAINTENANCE"] = "1"
            if where in ("preview", "both"):
                invalid["previews"]["vars"]["DATABASE_CRON_OWNS_MAINTENANCE"] = "1"
            with self.subTest(where=where), self.assertRaises(ValueError):
                preview.validate(invalid)

    def test_native_preview_strips_production_and_uses_exact_isolated_config(self):
        native = copy.deepcopy(self.config)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "worker.js").write_text("export default {};")
            (root / "dashboard").mkdir()
            (root / "dashboard/index.html").write_text("fixture")
            result = preview.bundle_config(native, root)
            self.assertEqual(result["vars"], native["previews"]["vars"])
            self.assertEqual(result["ratelimits"], native["previews"]["ratelimits"])
            self.assertEqual(result["previews"], native["previews"])
            self.assertEqual(result["main"], str(root / "worker.js"))
            self.assertTrue(result["no_bundle"])
            for key in ("routes", "triggers", "env"):
                self.assertNotIn(key, result)
            self.assertNotEqual(result["vars"]["SUPABASE_URL"], native["vars"]["SUPABASE_URL"])
            self.assertEqual(native["main"], "src/index.ts")

    def test_native_rejects_legacy_flags_and_unknown_inherited_resources(self):
        for key, value in (
            ("EXPERIMENTAL_V2", "1"), ("V2_ONLY_MAINTENANCE", "1"),
            ("DATABASE_CRON_OWNS_MAINTENANCE", "1"), ("V2_TELEGRAM_ENABLED", "1"),
            ("SUPABASE_SECRET_KEY", "fixture-only")
        ):
            for where in ("vars", "previews"):
                invalid = copy.deepcopy(self.config)
                target = invalid["vars"] if where == "vars" else invalid["previews"]["vars"]
                target[key] = value
                with self.subTest(key=key, where=where), self.assertRaises(ValueError):
                    preview.validate(invalid)
        for key in ("kv_namespaces", "r2_buckets", "d1_databases", "services", "durable_objects"):
            for where in ("production", "preview"):
                invalid = copy.deepcopy(self.config)
                target = invalid if where == "production" else invalid["previews"]
                target[key] = []
                with self.subTest(key=key, where=where), self.assertRaises(ValueError):
                    preview.validate(invalid)

    def test_native_rejects_wrong_origin_cron_assets_and_rate_policy(self):
        for key in ("prod_origin", "preview_origin", "same_database", "fallback",
                    "preview_cron", "prod_cron", "rate_namespace", "rate_name",
                    "rate_policy", "second_limiter", "assets", "routes",
                    "observability", "workers_dev"):
            invalid = copy.deepcopy(self.config)
            if key == "prod_origin": invalid["vars"]["APP_ORIGIN"] = preview.PREVIEW_ORIGIN
            elif key == "preview_origin": invalid["previews"]["vars"]["APP_ORIGIN"] = preview.PRODUCTION_ORIGIN
            elif key == "same_database": invalid["previews"]["vars"]["SUPABASE_URL"] = invalid["vars"]["SUPABASE_URL"]
            elif key == "fallback": invalid["previews"]["vars"]["PREVIEW_FALLBACK_ORIGIN"] = preview.PRODUCTION_ORIGIN
            elif key == "preview_cron": invalid["previews"]["triggers"] = {"crons": []}
            elif key == "prod_cron": invalid["triggers"]["crons"] = []
            elif key == "rate_namespace": invalid["previews"]["ratelimits"][0]["namespace_id"] = invalid["ratelimits"][0]["namespace_id"]
            elif key == "rate_name": invalid["previews"]["ratelimits"][0]["name"] = "wrong"
            elif key == "rate_policy": invalid["previews"]["ratelimits"][0]["simple"]["limit"] = 0
            elif key == "second_limiter": invalid["previews"]["ratelimits"].append({"name":"OTHER","namespace_id":"100","simple":{"limit":120,"period":60}})
            elif key == "assets": invalid["assets"]["run_worker_first"] = []
            elif key == "routes": invalid["routes"] = []
            elif key == "observability": invalid["previews"]["observability"]["enabled"] = True
            else: invalid["workers_dev"] = False
            with self.subTest(key=key), self.assertRaises(ValueError):
                preview.validate(invalid)

    def test_project_pair_and_offline_beta_maintenance_plan(self):
        plan = preview.maintenance_plan(self.config)
        self.assertEqual(plan["environment"], "beta")
        self.assertEqual(plan["supabase_url"], preview.PREVIEW_DATABASE)
        self.assertEqual(plan["schedule"], "*/5 * * * *")
        self.assertEqual(plan["job_name"], "nicx-v2-beta-maintenance")
        self.assertEqual(plan["command"], "select monitor_v2.maintenance();")
        self.assertFalse(plan["preview_notifications"])
        self.assertTrue(plan["production_worker_schedule_unchanged"])
        self.assertEqual(plan["run_detail_retention_days"], 7)
        for target in ("production", "beta"):
            invalid = copy.deepcopy(self.config)
            variables = invalid["vars"] if target == "production" else invalid["previews"]["vars"]
            variables["SUPABASE_URL"] = "https://abcdefghijklmnopqrst.supabase.co"
            with self.subTest(target=target), self.assertRaises(ValueError):
                preview.maintenance_plan(invalid)
