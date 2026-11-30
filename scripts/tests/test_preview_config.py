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
