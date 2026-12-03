import hashlib
import json
import subprocess
import tarfile
import io
import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from release_version import ReleaseVersion
from schema_identity import ROOT, schema_identity


def load(file):
    spec = importlib.util.spec_from_file_location(file, Path(__file__).resolve().parents[1] / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


deploy = load("release-deploy.py")
current = load("release-current.py")
bundle = load("monitor-bundle.py")


class ReleaseDeployTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
        tag = "v2.0.0-beta.1"
        self.release = {"release": {"tag_name": tag, "draft": False, "prerelease": True, "immutable": True}}
        names = deploy.expected_names(ReleaseVersion.parse(tag))
        for name in names:
            (self.directory / name).write_text(self.commit if name == "SOURCE_COMMIT" else "b" * 64 if name == "SIGNING_KEY_SHA256" else "fixture")
        (self.directory / "SCHEMA_IDENTITY.json").write_text(json.dumps(schema_identity(self.commit)))
        self.make_bundle(bundle.official_metadata(self.commit, tag))
        self.rehash()

    def make_bundle(self, metadata):
        # Synthetic archive bytes; no package signing or release operation.
        with tarfile.open(self.directory / "monitor-bundle.tar.gz", "w:gz") as archive:
            for name, data in (("bundle.json", json.dumps(metadata).encode()),
                               ("worker.js", b"fixture"), ("dashboard/index.html", b"fixture")):
                member = tarfile.TarInfo(name)
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))

    def rehash(self):
        names = deploy.expected_names(ReleaseVersion.parse(self.release["release"]["tag_name"]))
        (self.directory / "SHA256SUMS").write_text("".join(f"{hashlib.sha256((self.directory/name).read_bytes()).hexdigest()}  {name}\n" for name in sorted(names)))
        self.release["release"]["assets"] = [{"name": p.name, "digest": "sha256:" + hashlib.sha256(p.read_bytes()).hexdigest()} for p in self.directory.iterdir()]

    def validate(self, commit=None, **overrides):
        apk = self.directory.parent / "fixture-apk"
        with patch.object(deploy, "official_inputs", return_value=(
                apk, self.directory.parent / "fixture-public.pem", "b"*64)):
            return deploy.validate(self.release, self.directory, commit or self.commit,
                                   apk_bin=overrides.get("apk_bin", apk))

    def test_immutable_beta_assets(self):
        with patch.object(deploy, "verify_apk_pair") as verify:
            self.assertEqual(self.validate(), "beta")
            args = verify.call_args.args
            self.assertEqual(args[0], self.directory.resolve())
            self.assertEqual(args[4:], ("b" * 64, self.commit))
            self.assertEqual({v["arch"] for v in args[1].values()}, {"aarch64_cortex-a53", "noarch"})
            self.assertTrue(all(v["version"] == "2.0.0_beta1-r1" for v in args[1].values()))

    def test_relative_artifact_directory_works_outside_checkout(self):
        import os
        previous = Path.cwd()
        try:
            os.chdir(self.directory.parent)
            with patch.object(deploy,"official_inputs",return_value=(
                    self.directory/"apk",self.directory/"public.pem","b"*64)), \
                    patch.object(deploy,"verify_apk_pair") as verify:
                self.assertEqual(deploy.validate(self.release,Path(self.directory.name),
                    self.commit,apk_bin=Path("fixture-apk")),"beta")
                self.assertEqual(verify.call_args.args[0],self.directory.resolve())
        finally:
            os.chdir(previous)

    def test_independent_trust_is_mandatory_and_manifest_cannot_choose_it(self):
        with patch.object(deploy, "verify_apk_pair") as verify:
            for override in ({"apk_bin": None},):
                with self.subTest(override=override), self.assertRaisesRegex(ValueError, "Independent"):
                    self.validate(**override)
            (self.directory / "SIGNING_KEY_SHA256").write_text("c"*64)
            self.rehash()
            with self.assertRaisesRegex(ValueError, "independent trust anchor"):
                self.validate()
            verify.assert_not_called()

    def test_prepared_assets_do_not_need_fabricated_publication_event(self):
        apk = self.directory.parent / "fixture-apk"
        with patch.object(deploy,"official_inputs",return_value=(apk, apk, "b"*64)), \
                patch.object(deploy,"verify_apk_pair") as verify:
            self.assertEqual(deploy.validate_artifacts(self.directory,self.commit,
                self.release["release"]["tag_name"],apk_bin=apk),"beta")
            verify.assert_called_once()
        with patch.object(deploy,"official_inputs",side_effect=ValueError("Pinned release trust digest mismatch")):
            with self.assertRaisesRegex(ValueError,"Pinned release trust"):
                deploy.validate_artifacts(self.directory,self.commit,
                    self.release["release"]["tag_name"],apk_bin=apk)

    def test_signature_identity_and_payload_failures_are_fatal(self):
        for failure in (ValueError("wrong payload"), OSError("missing key"),
                        subprocess.CalledProcessError(1, ["apk", "verify"])):
            with self.subTest(failure=failure), patch.object(deploy, "verify_apk_pair", side_effect=failure):
                with self.assertRaisesRegex(ValueError, "Trusted APK signature"):
                    self.validate()

    def test_verified_assets_cannot_change_during_inspection(self):
        def change(*args):
            (self.directory / next(iter(args[1]))).write_bytes(b"changed")
        with patch.object(deploy, "verify_apk_pair", side_effect=change):
            with self.assertRaisesRegex(ValueError, "changed during verification"):
                self.validate()

    def test_manifest_cannot_change_during_inspection(self):
        def change(*args):
            path=self.directory/"SHA256SUMS"
            path.write_text(path.read_text()+"\n")
        with patch.object(deploy,"verify_apk_pair",side_effect=change):
            with self.assertRaisesRegex(ValueError,"manifest changed during verification"):
                self.validate()

    def test_rehashed_wrong_schema_and_candidate_bundle_rejected(self):
        original = schema_identity(self.commit)
        invalid = {**original, "schema_sha256": "0"*64}
        (self.directory / "SCHEMA_IDENTITY.json").write_text(json.dumps(invalid))
        self.rehash()
        with self.assertRaisesRegex(ValueError, "schema identity mismatch"):
            self.validate()
        (self.directory / "SCHEMA_IDENTITY.json").write_text(json.dumps(original))
        self.make_bundle(bundle.local_beta_metadata(self.commit, "v2.0.0-beta.1"))
        self.rehash()
        with self.assertRaisesRegex(ValueError, "bundle identity mismatch"):
            self.validate()

    def test_legacy_release_and_nonregular_manifest_rejected(self):
        self.release["release"]["tag_name"] = "v1.1.5-beta.2"
        with self.assertRaisesRegex(ValueError, "require a V2"):
            self.validate()
        self.release["release"]["tag_name"] = "v2.0.0-beta.1"
        manifest = self.directory / "SHA256SUMS"
        content = manifest.read_bytes()
        manifest.unlink()
        with tempfile.TemporaryDirectory() as outside:
            file = Path(outside) / "manifest"
            file.write_bytes(content)
            manifest.symlink_to(file)
            with self.assertRaisesRegex(ValueError, "Invalid release artifact"):
                self.validate()

    def test_wrong_flag_or_mutable_release_rejected(self):
        for key, value in [("prerelease", False), ("draft", True), ("immutable", False)]:
            with self.subTest(key=key):
                old = self.release["release"][key]
                self.release["release"][key] = value
                with self.assertRaises(ValueError):
                    self.validate()
                self.release["release"][key] = old

    def test_tampered_asset_and_wrong_source_rejected(self):
        with self.assertRaisesRegex(ValueError, "source"):
            self.validate("0" * 40)
        (self.directory / "monitor-bundle.tar.gz").write_text("changed")
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.validate()

    def test_server_digest_and_unexpected_files_rejected(self):
        self.release["release"]["assets"][0]["digest"] = "sha256:" + "0" * 64
        with self.assertRaisesRegex(ValueError, "digest"):
            self.validate()
        (self.directory / "unexpected").touch()
        with self.assertRaisesRegex(ValueError, "files"):
            self.validate()

    def test_old_reruns_blocked_only_within_channel(self):
        def published(tag, beta, draft=False):
            return {"tag_name": tag, "prerelease": beta, "draft": draft}
        rows = [published("v1.1.2", False), published("v1.1.3-beta.2", True), published("v1.1.3-beta.10", True, True)]
        current.check("v1.1.2", rows)
        current.check("v1.1.3-beta.2", rows)
        rows.append(published("v1.1.3-beta.10", True))
        with self.assertRaisesRegex(ValueError, "superseded"):
            current.check("v1.1.3-beta.2", rows)
        current.check("v1.1.2", rows)

    def test_alpha_and_beta_share_supersession_environment(self):
        rows = [
            {"tag_name": "v2.0.0-alpha.12", "prerelease": True, "draft": False},
            {"tag_name": "v2.0.0-beta.1", "prerelease": True, "draft": False},
            {"tag_name": "v2.0.0", "prerelease": False, "draft": False},
        ]
        current.check("v2.0.0-beta.1", rows)
        current.check("v2.0.0", rows)
        with self.assertRaisesRegex(ValueError, "superseded"):
            current.check("v2.0.0-alpha.12", rows)
