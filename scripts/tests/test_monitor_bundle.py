import importlib.util
import io
import json
import os
import tarfile
import tempfile
import unittest
import sys
from pathlib import Path
from unittest.mock import patch

module_path = Path(__file__).resolve().parents[1] / "monitor-bundle.py"
sys.path.insert(0, str(module_path.parent))
spec = importlib.util.spec_from_file_location("monitor_bundle", module_path)
bundle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bundle)


class MonitorBundleTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.archive = self.root / "monitor-bundle.tar.gz"
        self.destination = self.root / "extracted"
        self.revision = "a" * 40

    def make_archive(self, extra=()):
        members = [
            ("bundle.json", json.dumps({"source_commit": self.revision}).encode()),
            ("worker.js", b"export default {};"),
            ("dashboard/index.html", b"index"),
            *extra,
        ]
        with tarfile.open(self.archive, "w:gz") as archive:
            for name, content in members:
                info = tarfile.TarInfo(name)
                info.size = len(content)
                archive.addfile(info, io.BytesIO(content))

    def test_build_drops_ambient_tools_and_cloud_credentials(self):
        with patch.dict(os.environ, {"PATH": "/usr/bin", "GH_TOKEN": "gh", "GITHUB_TOKEN": "github",
                                    "AWS_ACCESS_KEY_ID": "aws", "HOME": "/host-home",
                                    "NODE_OPTIONS": "--require=untrusted.js"}, clear=True):
            env = bundle.build_environment(self.root, "https://fixture.supabase.co", "public-fixture")
        self.assertEqual(env["PATH"], "/usr/bin")
        self.assertEqual(env["HOME"], str(self.root))
        self.assertEqual(env["VITE_SUPABASE_ANON_KEY"], "public-fixture")
        self.assertEqual(env["VITE_MONITOR_CHANNEL"], "stable")
        self.assertEqual(bundle.build_environment(self.root, "https://fixture.supabase.co", "public-fixture", "beta")["VITE_MONITOR_CHANNEL"], "beta")
        self.assertFalse({"GH_TOKEN", "GITHUB_TOKEN", "AWS_ACCESS_KEY_ID", "NODE_OPTIONS"} & env.keys())

    def test_manual_build_requires_explicit_channel(self):
        with patch.object(sys, "argv", ["monitor-bundle.py", "build", str(self.archive),
                                         "--source-commit", self.revision]), patch.object(bundle, "build") as build:
            with self.assertRaises(SystemExit):
                bundle.main()
            build.assert_not_called()

    def test_beta_refuses_to_build_against_the_production_database(self):
        production = {"SUPABASE_URL": "https://abcdefghijklmnopqrst.supabase.co"}
        config = {"vars": production, "previews": {"vars": production}}
        with self.assertRaisesRegex(ValueError, "distinct"):
            bundle.database_for_build(config, "beta")

    def test_pack_and_unpack_use_the_same_archive_limits(self):
        worker = self.root / "worker.js"
        dashboard = self.root / "dashboard"
        dashboard.mkdir()
        worker.write_bytes(b"worker")
        (dashboard / "index.html").write_bytes(b"dashboard")
        limit = worker.stat().st_size + (dashboard / "index.html").stat().st_size + len(
            json.dumps({"source_commit": self.revision}, sort_keys=True).encode()
        )
        with patch.object(bundle, "MAX_MEMBERS", 3, create=True), patch.object(bundle, "MAX_BYTES", limit):
            bundle.pack(self.archive, worker, dashboard, self.revision)
            bundle.unpack(self.archive, self.destination, self.revision)
            self.archive.unlink()
            (dashboard / "index.html").write_bytes(b"dashboard!")
            with self.assertRaisesRegex(ValueError, "size"):
                bundle.pack(self.archive, worker, dashboard, self.revision)
            self.assertFalse(self.archive.exists())
            (dashboard / "index.html").write_bytes(b"dashboard")
            (dashboard / "too-many.txt").touch()
            with self.assertRaisesRegex(ValueError, "file count"):
                bundle.pack(self.archive, worker, dashboard, self.revision)
            self.assertFalse(self.archive.exists())

    def test_release_bundle_cannot_cross_channels(self):
        worker = self.root / "worker.js"
        dashboard = self.root / "dashboard"
        dashboard.mkdir()
        worker.write_text("export default {};")
        (dashboard / "index.html").write_text("index")
        config = json.loads((bundle.ROOT / "apps/worker/wrangler.jsonc").read_text())
        bundle.pack(self.archive, worker, dashboard, self.revision, "v1.1.5-beta.2", bundle.database_for_build(config, "beta"))
        bundle.unpack(self.archive, self.destination, self.revision, "v1.1.5-beta.2")
        with self.assertRaisesRegex(ValueError, "target mismatch"):
            bundle.unpack(self.archive, self.root / "stable", self.revision, "v1.1.5")

    def test_v2_tag_cannot_use_legacy_web_builder_or_unpacker(self):
        tag = "v2.0.0-beta.1"
        worker = self.root / "worker.js"
        dashboard = self.root / "dashboard"
        dashboard.mkdir()
        worker.write_text("export default {};")
        (dashboard / "index.html").write_text("fixture")
        with self.assertRaisesRegex(ValueError, "native V2 web bundle"):
            bundle.pack(self.archive, worker, dashboard, self.revision, tag, "https://fixture.supabase.co")
        self.assertFalse(self.archive.exists())
        with patch.object(bundle.subprocess, "run") as run:
            with self.assertRaisesRegex(ValueError, "native V2 web bundle"):
                bundle.build(self.archive, self.revision, "beta", tag)
            run.assert_not_called()
        self.make_archive()
        with self.assertRaisesRegex(ValueError, "native V2 web bundle"):
            bundle.unpack(self.archive, self.destination, self.revision, tag)
        self.assertFalse(self.destination.exists())

    def test_extraction_validates_source(self):
        self.make_archive()
        bundle.unpack(self.archive, self.destination, self.revision)
        self.assertTrue((self.destination / "worker.js").is_file())
        with self.assertRaisesRegex(ValueError, "source"):
            bundle.unpack(self.archive, self.root / "bad-source", "0" * 40)

    def test_extraction_rejects_archive_paths_and_duplicates(self):
        for name in ("dashboard/../worker.js", "/dashboard/file.js", "worker.js", "unknown"):
            with self.subTest(name=name):
                self.make_archive([(name, b"bad")])
                with self.assertRaises(ValueError):
                    bundle.unpack(self.archive, self.destination, self.revision)
                self.assertFalse(self.destination.exists())


if __name__ == "__main__":
    unittest.main()
