import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
spec = importlib.util.spec_from_file_location("verify_beta_candidate", SCRIPTS / "verify-beta-candidate.py")
candidate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(candidate)
spec = importlib.util.spec_from_file_location("monitor_bundle_for_candidate", SCRIPTS / "monitor-bundle.py")
bundle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bundle)


class LocalBetaCandidateTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.directory = self.root / "candidate"
        self.directory.mkdir()
        self.tag = "v2.0.0-beta.1"
        self.commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=candidate.ROOT, text=True).strip()
        self.packages = candidate.expected_packages(self.tag)
        for name in self.packages:
            (self.directory / name).write_bytes(b"synthetic APK fixture")
        (self.directory / "SOURCE_COMMIT").write_text(self.commit + "\n")
        (self.directory / "SIGNING_KEY_SHA256").write_text("a"*64 + "\n")
        schema = bundle.schema_identity(self.commit, candidate.ROOT)
        (self.directory / candidate.SCHEMA).write_text(json.dumps(schema))
        self.make_bundle(bundle.local_beta_metadata(self.commit, self.tag))
        self.manifest()

    def make_bundle(self, metadata):
        with tarfile.open(self.directory / candidate.BUNDLE, "w:gz") as archive:
            for name, body in (("bundle.json", json.dumps(metadata).encode()),
                               ("worker.js", b"synthetic Worker"),
                               ("dashboard/index.html", b"synthetic dashboard")):
                item = tarfile.TarInfo(name)
                item.size = len(body)
                archive.addfile(item, io.BytesIO(body))

    def manifest(self):
        files = sorted(p for p in self.directory.iterdir() if p.name != "SHA256SUMS")
        (self.directory / "SHA256SUMS").write_text("".join(
            f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in files))

    def verify(self, tag=None):
        return candidate.verify(self.directory, self.commit, tag or self.tag,
                                self.root / "apk", self.root / "test.pem")

    def test_valid_local_fixture_does_not_claim_release_trust(self):
        # Real committed schema and actual bounded archive inspector;
        # mock only APK signature verification for the synthetic fixture.
        with patch.object(candidate, "verify_test_pair") as check:
            result = self.verify()
            check.assert_called_once()
        self.assertEqual(result["trust"], "local-test-key-only")
        self.assertIn("no release or deployment readiness", result["scope"])
        self.assertEqual(result["source_commit"], self.commit)
        self.assertEqual(len(result["files"]), 6)

    def test_initial_alpha_pair_and_bundle_must_match(self):
        tag = "v2.0.0-alpha.1"
        for name in self.packages:
            (self.directory / name).unlink()
        self.packages = candidate.expected_packages(tag)
        for name in self.packages:
            self.assertIn("2.0.0_alpha1-r1",name)
            (self.directory/name).write_bytes(b"synthetic Alpha APK")
        self.make_bundle(bundle.local_alpha_metadata(self.commit,tag))
        self.manifest()
        with patch.object(candidate,"verify_test_pair") as check:
            self.assertEqual(self.verify(tag)["trust"],"local-test-key-only")
            check.assert_called_once()
            check.reset_mock()
            self.make_bundle(bundle.local_beta_metadata(self.commit,self.tag))
            self.manifest()
            with self.assertRaises(subprocess.CalledProcessError) as rejected:
                self.verify(tag)
            self.assertIn("inspect-local-alpha",rejected.exception.cmd)
            check.assert_not_called()
        with self.assertRaisesRegex(ValueError,"Local Alpha"):
            candidate.expected_packages("v2.0.0-alpha.2")

    def test_private_update_candidate_pair_requires_explicit_mode_and_separate_test_trust(self):
        tag = "v2.1.0-alpha.1"
        for name in self.packages:
            (self.directory / name).unlink()
        self.packages = candidate.expected_packages(tag, private_update=True)
        for name in self.packages:
            self.assertIn("2.1.0_alpha1-r1", name)
            (self.directory / name).write_bytes(b"synthetic minor update APK")
        self.make_bundle(bundle.local_private_update_metadata(self.commit, tag))
        path = self.directory / candidate.PRIVATE_UPDATE_BUNDLE
        (self.directory / candidate.BUNDLE).rename(path)
        self.manifest()
        apk, key = self.root / "apk", self.root / "test.pem"
        verify = lambda: candidate.verify(self.directory, self.commit, tag, apk, key, private_update=True)
        with patch.object(candidate, "require_digest") as pinned, patch.object(candidate, "verify_test_pair") as check:
            result = verify()
            self.assertEqual(result["release_tag"], tag)
            self.assertIn("no upgrade compatibility", result["scope"])
            self.assertEqual(result["trust"], "local-test-key-only")
            pinned.assert_called_once_with(apk, candidate.APK_BINARY_SHA256, candidate.MAX_BINARY)
            check.assert_called_once()
            check.reset_mock()
            pinned.reset_mock()
            native = next(name for name in self.packages if name.startswith("nicx-telemetry-"))
            wrong = self.directory / native.replace("2.1.0_alpha1", "2.0.0_alpha2")
            (self.directory / native).rename(wrong)
            self.manifest()
            with self.assertRaisesRegex(ValueError, "Unexpected or missing"):
                verify()
            wrong.rename(self.directory / native)
            self.manifest()
            check.assert_not_called()
            with self.assertRaises(ValueError):
                self.verify(tag)
            pinned.side_effect = ValueError("wrong pinned APK tool")
            with self.assertRaisesRegex(ValueError, "wrong pinned APK tool"):
                verify()
            check.assert_not_called()
            pinned.side_effect = None
            (self.directory / "SIGNING_KEY_SHA256").write_text(candidate.FIRMWARE_DER_SHA256 + "\n")
            self.manifest()
            with self.assertRaisesRegex(ValueError, "separate test key"):
                verify()
            check.assert_not_called()
            (self.directory / "SIGNING_KEY_SHA256").write_text("a"*64 + "\n")
            self.manifest()
            build = self.apk_build_fixture()
            output = self.root / "private-assembled"
            result = candidate.assemble(output, build, path, self.commit, tag, apk, key, private_update=True)
            self.assertEqual(result["release_tag"], tag)
            self.assertTrue((output / candidate.PRIVATE_UPDATE_BUNDLE).is_file())
            self.assertFalse((output / candidate.BUNDLE).exists())
            self.assertEqual(candidate.digest(output / path.name), candidate.digest(path))
            check.reset_mock()
            (build / "SOURCE_COMMIT").write_text("b"*40 + "\n")
            with self.assertRaisesRegex(ValueError, "Original APK build source"):
                candidate.assemble(self.root / "bad", build, path, self.commit, tag, apk, key, private_update=True)
            self.assertFalse((self.root / "bad").exists())
            check.assert_not_called()

    def test_tampering_missing_extra_and_symlink_rejected_before_apk(self):
        with patch.object(candidate, "verify_test_pair") as check:
            path = self.directory / next(iter(self.packages))
            original = path.read_bytes()
            path.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "checksum mismatch"):
                self.verify()
            path.write_bytes(original)
            (self.directory / "extra").touch()
            with self.assertRaisesRegex(ValueError, "Unexpected"):
                self.verify()
            (self.directory / "extra").unlink()
            path.unlink()
            with self.assertRaisesRegex(ValueError, "Unexpected"):
                self.verify()
            external = self.root / "external"
            external.write_bytes(original)
            path.symlink_to(external)
            with self.assertRaisesRegex(ValueError, "Invalid local candidate file"):
                self.verify()
            check.assert_not_called()

    def test_source_schema_and_wrong_beta_bundle_fail_before_apk(self):
        with patch.object(candidate, "verify_test_pair") as check:
            src = self.directory / "SOURCE_COMMIT"
            src.write_text("b"*40 + "\n")
            self.manifest()
            with self.assertRaisesRegex(ValueError, "source mismatch"):
                self.verify()
            src.write_text(self.commit + "\n")
            schema_path = self.directory / candidate.SCHEMA
            schema = json.loads(schema_path.read_text())
            original = schema_path.read_text()
            schema["files"].reverse()
            schema_path.write_text(json.dumps(schema))
            self.manifest()
            with self.assertRaisesRegex(ValueError, "schema identity mismatch"):
                self.verify()
            schema_path.write_text(original)
            self.make_bundle({"source_commit": self.commit})
            self.manifest()
            with self.assertRaises(subprocess.CalledProcessError) as rejected:
                self.verify()
            self.assertEqual(rejected.exception.returncode, 1)
            self.assertIn(b"Monitor bundle error: Local Beta bundle provenance mismatch",
                          rejected.exception.stderr)
            self.assertIn("inspect-local-beta", rejected.exception.cmd)
            check.assert_not_called()

    def test_release_channel_and_duplicate_manifest_rejected(self):
        with patch.object(candidate, "verify_test_pair") as check:
            for tag in ("v1.1.2-beta.1", "v2.0.0", "v3.0.0-beta.1"):
                with self.assertRaisesRegex(ValueError, "V2.0 Beta"):
                    self.verify(tag)
            manifest = self.directory / "SHA256SUMS"
            text = manifest.read_text()
            manifest.write_text(text + text.splitlines()[0] + "\n")
            with self.assertRaisesRegex(ValueError, "checksum entry"):
                self.verify()
            check.assert_not_called()

    def payload_fixture(self, package):
        root = self.root / package
        root.mkdir()
        if package == "nicx-telemetry":
            static = candidate.NATIVE_STATIC
            prefix = "openwrt/nicx-telemetry/files/"
            modes = {**static, **candidate.NATIVE_BINARIES,
                     "usr/lib/nicx-telemetry/version":0o644,
                     **{"lib/apk/packages/nicx-telemetry."+n:0o644
                        for n in ("list","conffiles","conffiles_static")}}
            (root/"etc/nicx-telemetry").mkdir(parents=True,mode=0o700)
        else:
            static = candidate.LUCI_STATIC
            prefix = "openwrt/luci-app-nicx-telemetry/"
            modes = {**static,"lib/apk/packages/luci-app-nicx-telemetry.list":0o644}
        for rel, mode in modes.items():
            path = root / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            if rel in static:
                source = prefix + ("htdocs/" + rel[4:] if package != "nicx-telemetry"
                    and rel.startswith("www/") else "root/"+rel if package != "nicx-telemetry" else rel)
                data = subprocess.check_output(["git","show",self.commit+":"+source],cwd=candidate.ROOT)
            elif rel.endswith("/version"):
                data = b"2.0.0_beta1-r1\n"
            else:
                data = b"synthetic"
            path.write_bytes(data)
            path.chmod(mode)
        # Build fixture public LuCI tree with installable directory modes
        # independent of the test runner's umask (CI may use 0077).
        if package == "luci-app-nicx-telemetry":
            for filename in candidate.LUCI_STATIC:
                for rel in Path(filename).parents:
                    if str(rel) != ".":
                        (root / rel).chmod(0o755)
        metadata = root / "lib/apk/packages" / package
        listing = [rel for rel in modes if not rel.startswith("lib/apk/packages/")]
        metadata.with_suffix(".list").write_text("".join("/"+rel+"\n" for rel in sorted(listing)))
        if package == "nicx-telemetry":
            conffile = "/etc/config/nicx-telemetry"
            digest = hashlib.sha256((root / conffile.lstrip("/")).read_bytes()).hexdigest()
            metadata.with_suffix(".conffiles").write_text(conffile+"\n")
            metadata.with_suffix(".conffiles_static").write_text(conffile+" "+digest+"\n")
        return root

    def test_payload_metadata_matches_exact_files(self):
        for package in ("nicx-telemetry","luci-app-nicx-telemetry"):
            root=self.payload_fixture(package)
            check=lambda: candidate.check_payload(root,package,self.commit,"2.0.0_beta1-r1")
            check()
            for path in (root/"lib/apk/packages").iterdir():
                data=path.read_bytes()
                path.write_bytes(data+b"unexpected\n")
                with self.subTest(path=path),self.assertRaisesRegex(ValueError,"metadata"):
                    check()
                path.write_bytes(data)

    def test_native_recipe_installs_only_the_verified_static_and_binary_payload(self):
        recipe = (candidate.ROOT / "openwrt/nicx-telemetry/Makefile").read_text()
        body = recipe.split("define Package/nicx-telemetry/install\n", 1)[1].split("\nendef", 1)[0]
        installed = {}
        for line in body.splitlines():
            parts = line.strip().split()
            if len(parts) == 3 and parts[0] in ("$(INSTALL_DATA)", "$(INSTALL_BIN)") and parts[1].startswith("./files/"):
                rel = parts[1].removeprefix("./files/")
                self.assertEqual(parts[2], "$(1)/" + rel)
                self.assertNotIn(rel, installed)
                installed[rel] = 0o644 if parts[0] == "$(INSTALL_DATA)" else 0o755
        self.assertEqual(installed, candidate.NATIVE_STATIC)
        binary_lines = [line.strip().split() for line in body.splitlines() if "$(PKG_BUILD_DIR)/bin/" in line]
        self.assertEqual(binary_lines, [["$(INSTALL_BIN)", *[
            "$(PKG_BUILD_DIR)/bin/" + Path(name).name for name in candidate.NATIVE_BINARIES
        ], "$(1)/usr/lib/nicx-telemetry/"]])
        self.assertNotIn("$(CP)", body)
        self.assertNotIn("agent.sh", body)
        self.assertNotIn("agent-v2.sh", body)
        self.assertIn("chmod 700 $(1)/etc/nicx-telemetry", body)

    def test_exact_static_payload_rejects_legacy_extra_source_drift_and_bad_modes(self):
        root = self.payload_fixture("nicx-telemetry")
        check = lambda: candidate.check_payload(root,"nicx-telemetry",self.commit,"2.0.0_beta1-r1")
        check()
        extra = root/"usr/lib/nicx-telemetry/agent-v2.sh"
        extra.write_bytes(b"retired")
        with self.assertRaisesRegex(ValueError,"Unexpected or unsafe"):
            check()
        extra.unlink()
        init = root/"etc/init.d/nicx-telemetry"
        old = init.read_bytes()
        init.write_bytes(old+b"\n")
        with self.assertRaisesRegex(ValueError,"differs from source"):
            check()
        init.write_bytes(old)
        init.chmod(0o4755)
        with self.assertRaisesRegex(ValueError,"Unexpected or unsafe"):
            check()
        init.chmod(0o755)
        path = root/"usr/lib/nicx-telemetry/nicx-daemon"
        path.unlink()
        with self.assertRaisesRegex(ValueError,"Incomplete"):
            check()
        path.symlink_to(init)
        with self.assertRaisesRegex(ValueError,"Unexpected or unsafe"):
            check()

    def test_luci_requires_all_four_source_assets_and_no_scratch(self):
        root = self.payload_fixture("luci-app-nicx-telemetry")
        check = lambda: candidate.check_payload(root,"luci-app-nicx-telemetry",self.commit,"2.0.0_beta1-r1")
        check()
        scratch = root/"www/luci-static/resources/nicx-telemetry.css.o"
        scratch.write_bytes(b"scratch")
        with self.assertRaisesRegex(ValueError,"Unexpected or unsafe"):
            check()
        scratch.unlink()
        path = root/"www/luci-static/resources/nicx-telemetry.css"
        path.unlink()
        with self.assertRaisesRegex(ValueError,"Incomplete"):
            check()

    def test_luci_public_directory_permissions_are_traversable(self):
        # Signed APK3 copies package directory metadata, not just file modes.
        # A 0700 public ancestor can prevent uhttpd/rpcd from traversing JS,
        # CSS, menu and ACL even while all four leaf files remain 0644.
        root = self.payload_fixture("luci-app-nicx-telemetry")
        check = lambda: candidate.check_payload(
            root, "luci-app-nicx-telemetry", self.commit, "2.0.0_beta1-r1")
        public_dirs = (
            "www", "www/luci-static", "www/luci-static/resources",
            "www/luci-static/resources/view", "usr", "usr/share",
            "usr/share/luci", "usr/share/luci/menu.d", "usr/share/rpcd",
            "usr/share/rpcd/acl.d")
        for rel in public_dirs:
            (root / rel).chmod(0o755)
        check()
        for rel in public_dirs:
            path = root / rel
            with self.subTest(public_directory=rel):
                path.chmod(0o700)
                try:
                    with self.assertRaisesRegex(ValueError, "public LuCI directory"):
                        check()
                finally:
                    path.chmod(0o755)
                check()
        # A public ancestor with group-write permission is equally unsafe.
        public = root / "www/luci-static/resources/view"
        public.chmod(0o775)
        try:
            with self.assertRaisesRegex(ValueError, "public LuCI directory"):
                check()
        finally:
            public.chmod(0o755)
        check()
        # This check must not make the credential directory public.
        private = self.payload_fixture("nicx-telemetry")
        candidate.check_payload(private, "nicx-telemetry", self.commit,
                                "2.0.0_beta1-r1")
        self.assertEqual((private / "etc/nicx-telemetry").stat().st_mode & 0o777, 0o700)

    def apk_build_fixture(self):
        build = self.root / "original-apk-build"
        build.mkdir()
        for name in set(self.packages) | {"SOURCE_COMMIT", "SIGNING_KEY_SHA256"}:
            (build / name).write_bytes((self.directory / name).read_bytes())
        (build / "SHA256SUMS").write_text("".join(
            f"{candidate.digest(build / name)}  ./{name}\n" for name in sorted(self.packages)))
        return build

    def assemble(self, build, output, bundle_path=None):
        return candidate.assemble(output, build, bundle_path or self.directory / candidate.BUNDLE,
                                  self.commit, self.tag, self.root / "apk", self.root / "test.pem")

    def test_assembly_preserves_original_hashes_and_is_separate(self):
        build = self.apk_build_fixture()
        original = {p.name:p.read_bytes() for p in build.iterdir()}
        output = self.root / "assembled"
        with patch.object(candidate, "verify_test_pair") as check:
            result = self.assemble(build, output)
            check.assert_called_once()
        self.assertEqual(result["source_commit"], self.commit)
        self.assertEqual(result["trust"], "local-test-key-only")
        self.assertEqual(output.stat().st_mode & 0o777, 0o700)
        self.assertEqual(original, {p.name:p.read_bytes() for p in build.iterdir()})
        for name in self.packages:
            self.assertEqual(candidate.digest(output / name), candidate.digest(build / name))
        with self.assertRaises(FileExistsError):
            self.assemble(build, output)

    def test_assembly_refuses_changed_apk_and_mismatched_source_before_output(self):
        build = self.apk_build_fixture()
        output = self.root / "assembled"
        name = next(iter(self.packages))
        old = (build / name).read_bytes()
        (build / name).write_bytes(b"changed")
        with patch.object(candidate, "verify_test_pair") as check:
            with self.assertRaisesRegex(ValueError, "Original APK build checksum"):
                self.assemble(build, output)
            (build / name).write_bytes(old)
            (build / "SOURCE_COMMIT").write_text("b"*40+"\n")
            with self.assertRaisesRegex(ValueError, "Original APK build source"):
                self.assemble(build, output)
            check.assert_not_called()
        self.assertFalse(output.exists())

    def test_documented_separate_web_output_keeps_package_manifest_exact(self):
        docs = (candidate.ROOT / "docs/releases.md").read_text()
        self.assertIn('build-local-beta "$WEB/monitor-candidate.tar.gz"', docs)
        self.assertIn('--assemble-from "$OUTPUT" --candidate-bundle "$WEB/monitor-candidate.tar.gz"', docs)
        build = self.apk_build_fixture()
        extra = build / candidate.BUNDLE
        extra.write_bytes((self.directory / candidate.BUNDLE).read_bytes())
        output = self.root / "assembled"
        with patch.object(candidate, "verify_test_pair") as check:
            with self.assertRaisesRegex(ValueError, "Unexpected original APK build files"):
                self.assemble(build, output, extra)
            check.assert_not_called()
        self.assertFalse(output.exists())
        self.assertTrue(extra.is_file())

    def test_assembly_failed_final_inspection_does_not_leave_candidate(self):
        build = self.apk_build_fixture()
        output = self.root / "assembled"
        self.make_bundle({"source_commit":self.commit})
        with patch.object(candidate, "verify_test_pair") as check:
            with self.assertRaises(subprocess.CalledProcessError) as rejected:
                self.assemble(build, output)
            self.assertEqual(rejected.exception.returncode, 1)
            self.assertIn(b"Monitor bundle error: Local Beta bundle provenance mismatch",
                          rejected.exception.stderr)
            self.assertIn("inspect-local-beta", rejected.exception.cmd)
            check.assert_not_called()
        self.assertFalse(output.exists())
        self.assertTrue(build.is_dir())

    def test_exact_key_fingerprint_and_signed_apk_metadata(self):
        apk = self.root / "apk"
        apk.touch()
        key = self.root / "test.pem"
        key.write_text("public fixture")
        der = b"synthetic DER"
        fingerprint = hashlib.sha256(der).hexdigest()
        names = list(self.packages)
        def check_output(args, **kwargs):
            if args[0] == "openssl":
                return der
            self.assertIn("--network=no", args)
            expected = self.packages[Path(args[-1]).name]
            report = "".join(f"  {k}: {v}\n" for k,v in expected.items())
            if expected["name"] == "luci-app-nicx-telemetry":
                report += ("  depends: # 3 items\n    - libc\n    - luci-base\n"
                           f"    - nicx-telemetry={expected['version']}\n")
            return report
        with patch.object(candidate.subprocess, "check_output", side_effect=check_output), \
                patch.object(candidate.subprocess, "run") as run:
            candidate.verify_test_pair(self.directory, self.packages, apk, key, fingerprint)
            self.assertIn("--network=no", run.call_args.args[0])
            self.assertEqual(run.call_args.args[0][-2:], [str(self.directory/n) for n in names])
            run.reset_mock()
            with self.assertRaisesRegex(ValueError, "fingerprint mismatch"):
                candidate.verify_test_pair(self.directory, self.packages, apk, key, "b"*64)
            run.assert_not_called()
        # An otherwise correct signed LuCI identity must not bypass the exact
        # native dependency verification in the actual pair verifier.
        def wrong_dependency(args, **kwargs):
            report = check_output(args, **kwargs)
            if isinstance(report, str):
                report = report.replace("nicx-telemetry=2.0.0_beta1-r1",
                                        "nicx-telemetry=2.0.0-r1")
            return report
        with patch.object(candidate.subprocess, "check_output", side_effect=wrong_dependency), \
                patch.object(candidate.subprocess, "run"):
            with self.assertRaisesRegex(ValueError, "exact matching native"):
                candidate.verify_test_pair(self.directory, self.packages, apk, key, fingerprint)
        with patch.object(candidate.subprocess, "check_output", side_effect=[der, "  name: nicx-telemetry\n  version: 2.0.0_beta1-r1\n  arch: noarch\n"]), \
                patch.object(candidate.subprocess, "run"):
            with self.assertRaisesRegex(ValueError, "architecture mismatch"):
                candidate.verify_test_pair(self.directory, self.packages, apk, key, fingerprint)
