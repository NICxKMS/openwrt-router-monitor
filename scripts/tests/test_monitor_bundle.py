import importlib.util
import gzip
import io
import hashlib
import json
import os
import tarfile
import tempfile
import subprocess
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

    def make_archive(self, extra=(), metadata=None, metadata_bytes=None):
        if metadata_bytes is None:
            metadata_bytes = json.dumps({"source_commit": self.revision} if metadata is None else metadata).encode()
        members = [
            ("bundle.json", metadata_bytes),
            ("worker.js", b"export default {};"),
            ("dashboard/index.html", b"index"),
            *extra,
        ]
        with tarfile.open(self.archive, "w:gz") as archive:
            for name, content in members:
                info = tarfile.TarInfo(name)
                info.size = len(content)
                archive.addfile(info, io.BytesIO(content))

    def test_private_update_candidate_archive_is_distinct_and_never_deployable(self):
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=bundle.ROOT, text=True).strip()
        tag = "v2.1.0-alpha.1"
        self.archive = self.root / bundle.PRIVATE_UPDATE_ARCHIVE
        metadata = bundle.local_private_update_metadata(commit, tag)
        self.assertTrue(metadata["candidate_only"])
        self.assertIs(metadata["synthetic_browser_key"], True)
        self.assertEqual(metadata["candidate_kind"], "private-preview-update")
        self.assertEqual(metadata["protocol"], 2)
        self.assertEqual(metadata["channel"], "alpha")
        self.make_archive(metadata=metadata)
        self.assertEqual(bundle.inspect_local_private_update(self.archive, commit, tag)["metadata"], metadata)
        with self.assertRaisesRegex(ValueError, "Local candidate cannot"):
            bundle.unpack(self.archive, self.destination, commit)
        self.assertFalse(self.destination.exists())
        with self.assertRaises(ValueError):
            bundle.inspect_release_bundle(self.archive, commit, tag)
        with self.assertRaises(ValueError):
            bundle.inspect_local_alpha(self.archive, commit, tag)
        with self.assertRaises(ValueError):
            bundle.inspect_local_private_update(self.archive, commit, "v2.0.0-alpha.2")
        self.archive.unlink()
        self.make_archive(metadata={k: v for k,v in metadata.items() if k != "synthetic_browser_key"})
        with self.assertRaisesRegex(ValueError, "provenance mismatch"):
            bundle.inspect_local_private_update(self.archive, commit, tag)
        with patch.object(bundle, "verify_local_private_update_source", side_effect=ValueError("source not qualified")), \
                patch.object(bundle.subprocess, "run") as run:
            with self.assertRaisesRegex(ValueError, "source not qualified"):
                bundle.build(self.archive, commit, "alpha", tag, local_private_update=True)
            run.assert_not_called()

    def test_private_update_builder_forces_synthetic_key(self):
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=bundle.ROOT, text=True).strip()
        archive = self.root / bundle.PRIVATE_UPDATE_ARCHIVE
        with patch.object(bundle, "verify_local_private_update_source"), \
                patch.dict(os.environ, {"VITE_SUPABASE_ANON_KEY": "sb_publishable_ambient_fixture"}), \
                patch.object(bundle, "build_environment", side_effect=ValueError("stop before build")) as env:
            with self.assertRaisesRegex(ValueError, "stop before build"):
                bundle.build(archive, commit, "alpha", "v2.1.0-alpha.1", local_private_update=True)
            self.assertEqual(env.call_args.args[2], bundle.PRIVATE_UPDATE_KEY)
            self.assertFalse(archive.exists())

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

    def test_decompression_budget_is_checked_before_tar_parser(self):
        # Exercise the stream limit with ordinary bytes and a reduced
        # test-only budget.
        with patch.object(bundle, "MAX_BYTES", 64), patch.object(bundle, "MAX_MEMBERS", 3):
            limit = bundle.MAX_BYTES + bundle.MAX_MEMBERS * 4096 + tarfile.RECORDSIZE * 2
            self.archive.write_bytes(gzip.compress(b"x" * (limit + 1)))
            with patch.object(bundle.tarfile, "open") as parser:
                with self.assertRaisesRegex(ValueError, "decompressed archive budget"):
                    bundle.unpack(self.archive, self.destination, self.revision)
                parser.assert_not_called()
            self.assertFalse(self.destination.exists())
        self.make_archive(extra=[("dashboard/" + "a" * 120 + ".js", b"valid")])
        bundle.unpack(self.archive, self.destination, self.revision)
        self.assertEqual((self.destination / "dashboard" / ("a" * 120 + ".js")).read_bytes(), b"valid")

    def test_v2_release_identity_cannot_cross_channels_or_use_candidate(self):
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=bundle.ROOT, text=True).strip()
        tag = "v2.0.0-beta.1"
        expected = bundle.official_metadata(commit, tag)
        self.assertEqual(expected["protocol"], 2)
        self.assertNotIn("candidate_only", expected)
        self.make_archive(metadata=expected)
        self.assertEqual(bundle.inspect_release_bundle(self.archive, commit, tag)["metadata"], expected)
        for wrong in ("v2.0.0", "v2.0.0-beta.2"):
            with self.assertRaisesRegex(ValueError, "provenance mismatch"):
                bundle.inspect_release_bundle(self.archive, commit, wrong)
        self.archive.unlink()
        self.make_archive(metadata={**expected,"channel":"stable"})
        with self.assertRaisesRegex(ValueError,"provenance mismatch"):
            bundle.unpack(self.archive,self.destination,commit,tag)
        self.assertFalse(self.destination.exists())
        self.archive.unlink()
        self.make_archive(metadata=bundle.local_beta_metadata(commit, tag))
        with self.assertRaisesRegex(ValueError, "provenance mismatch"):
            bundle.inspect_release_bundle(self.archive, commit, tag)

    def test_non_initial_publication_builder_and_unpacker_remain_fenced(self):
        worker = self.root / "worker.js"
        dashboard = self.root / "dashboard"
        dashboard.mkdir()
        worker.write_text("export default {};")
        (dashboard / "index.html").write_text("fixture")
        for tag in ("v1.1.5", "v2.0.0-beta.2", "v2.0.0"):
            reason = "require a V2" if tag.startswith("v1.") else "Official release blocked"
            with self.subTest(tag=tag):
                with self.assertRaisesRegex(ValueError, reason):
                    bundle.pack(self.archive, worker, dashboard, self.revision, tag, "https://fixture.supabase.co")
                self.assertFalse(self.archive.exists())
                with patch.object(bundle.subprocess, "run") as run:
                    with self.assertRaisesRegex(ValueError, reason):
                        bundle.build(self.archive, self.revision, "beta", tag)
                    run.assert_not_called()
                self.make_archive()
                with self.assertRaisesRegex(ValueError, reason):
                    bundle.unpack(self.archive, self.destination, self.revision, tag)
                self.assertFalse(self.destination.exists())
                self.archive.unlink()
        with patch.object(bundle.subprocess, "run") as run:
            with self.assertRaisesRegex(ValueError, "explicit V2 release tag"):
                bundle.build(self.archive, self.revision, "beta")
            run.assert_not_called()

    def test_initial_beta_release_archive_requires_exact_source_target_and_tag(self):
        commit = subprocess.check_output(["git","rev-parse","HEAD"],cwd=bundle.ROOT,text=True).strip()
        tag = "v2.0.0-beta.1"
        worker = self.root/"worker.js"
        worker.write_bytes(b"fixture worker")
        dashboard = self.root/"dashboard"
        dashboard.mkdir()
        (dashboard/"index.html").write_bytes(b"fixture dashboard")
        expected = bundle.official_metadata(commit,tag)
        with self.assertRaisesRegex(ValueError,"database target"):
            bundle.pack(self.archive,worker,dashboard,commit,tag,"https://wrong.invalid")
        bundle.pack(self.archive,worker,dashboard,commit,tag,expected["supabase_url"])
        self.assertEqual(bundle.inspect_release_bundle(self.archive,commit,tag)["metadata"],expected)
        bundle.unpack(self.archive,self.destination,commit,tag)
        self.assertEqual((self.destination/"worker.js").read_bytes(),worker.read_bytes())
        with patch.object(bundle,"verify_source",side_effect=ValueError("source not qualified")), \
                patch.object(bundle.subprocess,"run") as run:
            with self.assertRaisesRegex(ValueError,"source not qualified"):
                bundle.build(self.root/"fresh"/"monitor-bundle.tar.gz",commit,"beta",tag)
            run.assert_not_called()

    def test_candidate_and_official_output_refuse_dangling_alias(self):
        for local,name in ((True,"monitor-candidate.tar.gz"),(False,"monitor-bundle.tar.gz")):
            path=self.root/name
            target=self.root/"unintended.tar.gz"
            path.symlink_to(target)
            with self.subTest(local=local), patch.object(bundle,"local_beta_metadata",return_value={}), \
                    patch.object(bundle,"official_metadata",return_value={}), \
                    patch.object(bundle,"verify_source"), patch.object(bundle.subprocess,"run") as run:
                with self.assertRaisesRegex(FileExistsError,"symlink"):
                    bundle.build(path,self.revision,"beta","v2.0.0-beta.1",local_beta=local)
                run.assert_not_called()
            self.assertTrue(path.is_symlink())
            self.assertFalse(target.exists())
            path.unlink()

    def test_local_beta_metadata_uses_exact_committed_schema_and_target(self):
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=bundle.ROOT, text=True).strip()
        tag = "v2.0.0-beta.1"
        with patch.object(bundle.subprocess, "check_output", wraps=subprocess.check_output) as read:
            expected = bundle.local_beta_metadata(commit, tag)
        commands=[call.args[0] for call in read.call_args_list]
        self.assertIn(["git", "--no-replace-objects", "show", commit+":apps/worker/wrangler.jsonc"], commands)
        self.assertTrue(all(command[:2]==["git", "--no-replace-objects"] for command in commands))
        self.assertTrue(expected["candidate_only"])
        self.assertEqual(expected["protocol"], 2)
        self.assertEqual(expected["source_commit"], commit)
        self.assertEqual(expected["schema_sha256"], bundle.schema_identity(commit, bundle.ROOT)["schema_sha256"])
        config = json.loads(subprocess.check_output(["git", "show", commit+":apps/worker/wrangler.jsonc"], cwd=bundle.ROOT))
        self.assertEqual(expected["supabase_url"], config["previews"]["vars"]["SUPABASE_URL"])
        self.assertNotEqual(expected["supabase_url"], config["vars"]["SUPABASE_URL"])
        self.make_archive(metadata=expected)
        result = bundle.inspect_local_beta(self.archive, commit, tag)
        self.assertEqual(result["bundle_sha256"], hashlib.sha256(self.archive.read_bytes()).hexdigest())
        self.assertEqual(result["metadata"], expected)
        self.assertFalse(self.destination.exists())
        for version in ("v1.1.5-beta.1", "v2.0.0", "v3.0.0-beta.1"):
            with self.assertRaisesRegex(ValueError, "local V2.0 Beta"):
                bundle.inspect_local_beta(self.archive, commit, version)

    def test_initial_alpha_candidate_is_distinct_and_never_release_unpack(self):
        commit = subprocess.check_output(["git","rev-parse","HEAD"], cwd=bundle.ROOT, text=True).strip()
        alpha = bundle.local_alpha_metadata(commit,"v2.0.0-alpha.1")
        beta = bundle.local_beta_metadata(commit,"v2.0.0-beta.1")
        self.assertTrue(alpha["candidate_only"])
        self.assertEqual(alpha["channel"],"alpha")
        self.assertEqual(alpha["supabase_url"],beta["supabase_url"])
        self.assertEqual(alpha["schema_sha256"],beta["schema_sha256"])
        self.make_archive(metadata=alpha)
        self.assertEqual(bundle.inspect_local_alpha(self.archive,commit,"v2.0.0-alpha.1")["metadata"],alpha)
        with self.assertRaisesRegex(ValueError,"Local Beta bundle provenance mismatch"):
            bundle.inspect_local_beta(self.archive,commit,"v2.0.0-beta.1")
        with self.assertRaisesRegex(ValueError,"Local candidate"):
            bundle.unpack(self.archive,self.destination,commit,"v2.0.0-alpha.1")
        with self.assertRaisesRegex(ValueError,"Local Alpha"):
            bundle.local_alpha_metadata(commit,"v2.0.0-alpha.2")
        self.assertFalse(self.destination.exists())

    def test_initial_alpha_build_refuses_unqualified_source(self):
        with patch.object(bundle,"verify_local_alpha_source",side_effect=ValueError("source not qualified")), \
                patch.object(bundle.subprocess,"run") as run:
            with self.assertRaisesRegex(ValueError,"source not qualified"):
                bundle.build(self.archive,self.revision,"alpha","v2.0.0-alpha.1",local_alpha=True)
            run.assert_not_called()

    def test_candidate_writer_matches_inspector_and_never_release_unpack(self):
        worker = self.root / "worker.js"
        dashboard = self.root / "dashboard"
        dashboard.mkdir()
        worker.write_text("export default {};")
        (dashboard / "index.html").write_text("fixture")
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=bundle.ROOT, text=True).strip()
        tag = "v2.0.0-beta.1"
        metadata = bundle.local_beta_metadata(commit, tag)
        bundle.write_bundle(self.archive, worker, dashboard, metadata)
        self.assertEqual(bundle.inspect_local_beta(self.archive, commit, tag)["metadata"], metadata)
        with self.assertRaisesRegex(ValueError, "Local candidate"):
            bundle.unpack(self.archive, self.destination, commit, tag)
        self.assertFalse(self.destination.exists())

    def test_candidate_cli_requires_explicit_tag_and_candidate_name(self):
        tag = "v2.0.0-beta.1"
        with patch.object(sys, "argv", ["monitor-bundle.py", "build-local-beta", str(self.archive),
                                         "--source-commit", self.revision, "--release-tag", tag]), patch.object(bundle, "build") as build:
            self.assertEqual(bundle.main(), 0)
            build.assert_called_once_with(self.archive, self.revision, "beta", tag, local_beta=True)
        with patch.object(bundle, "local_beta_metadata", return_value={}), patch.object(bundle.subprocess, "run") as run:
            with self.assertRaisesRegex(ValueError, "candidate-only archive name"):
                bundle.build(self.archive, self.revision, "beta", tag, local_beta=True)
            run.assert_not_called()
        with patch.object(bundle.subprocess, "run") as run:
            with self.assertRaisesRegex(ValueError, "explicit Beta tag"):
                bundle.build(self.archive, self.revision, "stable", tag, local_beta=True)
            run.assert_not_called()

    def test_candidate_build_refuses_output_in_checkout_before_build(self):
        tag = "v2.0.0-beta.1"
        with patch.object(bundle, "local_beta_metadata", return_value={}), patch.object(bundle.subprocess, "run") as run:
            with self.assertRaisesRegex(ValueError, "outside the source checkout"):
                bundle.build(bundle.ROOT / "monitor-candidate.tar.gz", self.revision, "beta", tag, local_beta=True)
            run.assert_not_called()
        target = self.root / "monitor-candidate.tar.gz"
        target.write_bytes(b"previous")
        with patch.object(bundle, "local_beta_metadata", return_value={}), patch.object(bundle.subprocess, "run") as run:
            with self.assertRaises(FileExistsError):
                bundle.build(target, self.revision, "beta", tag, local_beta=True)
            run.assert_not_called()
        self.assertEqual(target.read_bytes(), b"previous")

    def test_local_preview_checks_exact_built_bytes_and_dry_run_only(self):
        worker = self.root / "index.js"
        worker.write_text("fixture Worker")
        dashboard = self.root / "dashboard"
        dashboard.mkdir()
        (dashboard / "index.html").write_text("fixture dashboard")
        config = {"vars":{"APP_ORIGIN":"https://prod.invalid"},
                  "previews":{"vars":{"APP_ORIGIN":"https://preview.invalid"},
                              "ratelimits":[{"namespace_id":"2"}]},
                  "assets":{"binding":"ASSETS","directory":"../dashboard/dist"}}
        expected = {"vars":config["previews"]["vars"],
                    "ratelimits":config["previews"]["ratelimits"],
                    "no_bundle":True,"main":str(self.root/"worker.js"),
                    "assets":dict(config["assets"],directory=str(dashboard))}
        for mutation in (None, {"routes":[]}, {"triggers":{}},
                         {"vars":config["vars"]}, {"no_bundle":False},
                         {"main":str(worker)}, {"ratelimits":[]}):
            def run(args, **kwargs):
                self.assertTrue(kwargs["check"])
                if "preview-config.py" in str(args[2]):
                    (self.root/"preview-wrangler.json").write_text(json.dumps({**expected,**(mutation or {})}))
                else:
                    self.assertEqual(args[:6], ["pnpm","--filter","@nicx/worker","exec","wrangler","deploy"])
                    self.assertIn("--dry-run",args)
                    self.assertEqual(args[args.index("--config")+1],str(self.root/"preview-wrangler.json"))
                    output=self.root/"preview-worker"
                    output.mkdir(exist_ok=True)
                    (output/"worker.js").write_bytes(worker.read_bytes())
            with patch.object(bundle.subprocess,"run",side_effect=run) as called:
                if mutation is None:
                    bundle.check_local_preview(self.root,worker,dashboard,config,{})
                    self.assertEqual(called.call_count,2)
                else:
                    with self.assertRaisesRegex(ValueError,"not isolated"):
                        bundle.check_local_preview(self.root,worker,dashboard,config,{})
                    self.assertEqual(called.call_count,1)
                self.assertEqual((self.root/"worker.js").read_bytes(),worker.read_bytes())

    def test_preview_dry_run_must_preserve_worker_bytes(self):
        worker=self.root/"index.js"
        worker.write_bytes(b"exact Worker")
        dashboard=self.root/"dashboard"
        dashboard.mkdir()
        (dashboard/"index.html").write_text("fixture")
        config={"previews":{"vars":{"APP_ORIGIN":"https://preview.invalid"},
                           "ratelimits":[{"namespace_id":"2"}]},
                "assets":{"binding":"ASSETS"}}
        def run(args,**kwargs):
            if "preview-config.py" in str(args[2]):
                (self.root/"preview-wrangler.json").write_text(json.dumps({
                    **config["previews"],"no_bundle":True,"main":str(self.root/"worker.js"),
                    "assets":dict(config["assets"],directory=str(dashboard))}))
            else:
                output=self.root/"preview-worker"
                output.mkdir()
                (output/"worker.js").write_bytes(b"different Worker")
        with patch.object(bundle.subprocess,"run",side_effect=run):
            with self.assertRaisesRegex(ValueError,"changed the verified Worker"):
                bundle.check_local_preview(self.root,worker,dashboard,config,{})

    def test_candidate_writer_refuses_nonregular_source_and_existing_output(self):
        worker = self.root / "worker.js"
        dashboard = self.root / "dashboard"
        dashboard.mkdir()
        worker.write_text("worker")
        (dashboard / "index.html").write_text("fixture")
        link = self.root / "worker-link"
        link.symlink_to(worker)
        with self.assertRaisesRegex(ValueError, "not regular"):
            bundle.write_bundle(self.archive, link, dashboard, {})
        (dashboard / "alias.js").symlink_to(worker)
        with self.assertRaisesRegex(ValueError, "regular files"):
            bundle.write_bundle(self.archive, worker, dashboard, {})
        (dashboard / "alias.js").unlink()
        self.archive.write_bytes(b"existing")
        with self.assertRaises(FileExistsError):
            bundle.write_bundle(self.archive, worker, dashboard, {})
        self.assertEqual(self.archive.read_bytes(), b"existing")

    def test_local_candidate_cannot_enter_ordinary_unpack(self):
        tag = "v2.0.0-beta.1"
        for marker in (True, False, None):
            self.make_archive(metadata={"source_commit": self.revision, "candidate_only": marker})
            for expected_tag in (None, tag, "v1.1.5-beta.1"):
                with self.subTest(marker=marker, tag=expected_tag), self.assertRaisesRegex(ValueError, "Local candidate"):
                    bundle.unpack(self.archive, self.destination, self.revision, expected_tag)
                self.assertFalse(self.destination.exists())

    def test_local_beta_rejects_changed_metadata_and_legacy_archive(self):
        expected = {"candidate_only": True, "protocol": 2,
                    "source_commit": self.revision, "release_tag": "v2.0.0-beta.1",
                    "channel": "beta", "supabase_url": "https://fixture.supabase.co",
                    "schema_sha256": "c"*64}
        with patch.object(bundle, "local_beta_metadata", return_value=expected):
            for field, value in (("candidate_only", 1), ("protocol", 1),
                                 ("source_commit", "b"*40), ("release_tag", "v2.0.0-beta.2"),
                                 ("channel", "stable"), ("supabase_url", "https://other.supabase.co"),
                                 ("schema_sha256", "d"*64), ("unexpected", "field")):
                with self.subTest(field=field):
                    self.make_archive(metadata={**expected, field: value})
                    with self.assertRaisesRegex(ValueError, "provenance mismatch"):
                        bundle.inspect_local_beta(self.archive, self.revision, expected["release_tag"])
            self.make_archive()
            with self.assertRaisesRegex(ValueError, "provenance mismatch"):
                bundle.inspect_local_beta(self.archive, self.revision, expected["release_tag"])

    def test_duplicate_or_non_object_bundle_provenance_is_rejected(self):
        for raw in (b'{"source_commit":"x","source_commit":"y"}', b'[]'):
            self.make_archive(metadata_bytes=raw)
            with self.assertRaisesRegex(ValueError, "provenance"):
                bundle.unpack(self.archive, self.destination, self.revision)
            self.assertFalse(self.destination.exists())

    def test_local_beta_inspection_rejects_bad_member_and_does_not_extract(self):
        expected = {"candidate_only": True}
        with patch.object(bundle, "local_beta_metadata", return_value=expected):
            self.make_archive(extra=[("dashboard/../outside", b"bad")], metadata=expected)
            with self.assertRaises(ValueError):
                bundle.inspect_local_beta(self.archive, self.revision, "v2.0.0-beta.1")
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

    def test_prerelease_stages_share_beta_database_but_not_artifact_identity(self):
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=bundle.ROOT, text=True).strip()
        alpha = bundle.official_metadata(commit, "v2.0.0-alpha.1")
        beta = bundle.official_metadata(commit, "v2.0.0-beta.1")
        stable = bundle.official_metadata(commit, "v2.0.0")
        self.assertEqual(alpha["supabase_url"], beta["supabase_url"])
        self.assertNotEqual(alpha["supabase_url"], stable["supabase_url"])
        self.assertEqual(alpha["channel"], "alpha")
        self.make_archive(metadata=alpha)
        with self.assertRaisesRegex(ValueError, "provenance mismatch"):
            bundle.inspect_release_bundle(self.archive, commit, "v2.0.0-beta.1")
        self.assertEqual(bundle.build_environment(self.root, alpha["supabase_url"], "fixture", "alpha")["VITE_MONITOR_CHANNEL"], "alpha")

if __name__ == "__main__":
    unittest.main()
