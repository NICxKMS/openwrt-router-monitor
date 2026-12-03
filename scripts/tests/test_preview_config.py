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


    def native_fixture(self):
        value = copy.deepcopy(self.config)
        value["vars"].pop("DATABASE_CRON_OWNS_MAINTENANCE")
        value["previews"]["vars"].pop("DATABASE_CRON_OWNS_MAINTENANCE")
        return value

    def test_prospective_native_shape_is_explicit_and_legacy_default_unchanged(self):
        native = self.native_fixture()
        self.assertEqual(preview.validate(native, native_only=True), preview.PREVIEW_ORIGIN)
        self.assertEqual(preview.validate(self.config), preview.PREVIEW_ORIGIN)
        with self.assertRaises(ValueError):
            preview.validate(native)
        with self.assertRaises(ValueError):
            preview.validate(self.config, native_only=True)

    def test_native_preview_strips_production_and_uses_exact_isolated_config(self):
        native = self.native_fixture()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "worker.js").write_text("export default {};")
            (root / "dashboard").mkdir()
            (root / "dashboard/index.html").write_text("fixture")
            result = preview.bundle_config(native, root, native_only=True)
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
                invalid = self.native_fixture()
                target = invalid["vars"] if where == "vars" else invalid["previews"]["vars"]
                target[key] = value
                with self.subTest(key=key, where=where), self.assertRaises(ValueError):
                    preview.validate(invalid, native_only=True)
        for key in ("kv_namespaces", "r2_buckets", "d1_databases", "services", "durable_objects"):
            for where in ("production", "preview"):
                invalid = self.native_fixture()
                target = invalid if where == "production" else invalid["previews"]
                target[key] = []
                with self.subTest(key=key, where=where), self.assertRaises(ValueError):
                    preview.validate(invalid, native_only=True)

    def test_native_rejects_wrong_origin_cron_assets_and_rate_policy(self):
        for key in ("prod_origin", "preview_origin", "same_database", "fallback",
                    "preview_cron", "prod_cron", "rate_namespace", "rate_name",
                    "rate_policy", "second_limiter", "assets", "routes",
                    "observability", "workers_dev"):
            invalid = self.native_fixture()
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
                preview.validate(invalid, native_only=True)
