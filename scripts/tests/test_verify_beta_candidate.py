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
            with self.assertRaises(subprocess.CalledProcessError):
                self.verify()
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
            return "".join(f"  {k}: {v}\n" for k,v in expected.items())
        with patch.object(candidate.subprocess, "check_output", side_effect=check_output), \
                patch.object(candidate.subprocess, "run") as run:
            candidate.verify_test_pair(self.directory, self.packages, apk, key, fingerprint)
            self.assertIn("--network=no", run.call_args.args[0])
            self.assertEqual(run.call_args.args[0][-2:], [str(self.directory/n) for n in names])
            run.reset_mock()
            with self.assertRaisesRegex(ValueError, "fingerprint mismatch"):
                candidate.verify_test_pair(self.directory, self.packages, apk, key, "b"*64)
            run.assert_not_called()
        with patch.object(candidate.subprocess, "check_output", side_effect=[der, "  name: nicx-telemetry\n  version: 2.0.0_beta1-r1\n  arch: noarch\n"]), \
                patch.object(candidate.subprocess, "run"):
            with self.assertRaisesRegex(ValueError, "architecture mismatch"):
                candidate.verify_test_pair(self.directory, self.packages, apk, key, fingerprint)
