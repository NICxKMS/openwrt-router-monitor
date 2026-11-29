import hashlib
import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from release_version import ReleaseVersion


def load(file):
    spec = importlib.util.spec_from_file_location(file, Path(__file__).resolve().parents[1] / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


deploy = load("release-deploy.py")
current = load("release-current.py")


class ReleaseDeployTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.commit = "a" * 40
        tag = "v1.1.5-beta.2"
        self.release = {"release": {"tag_name": tag, "draft": False, "prerelease": True, "immutable": True}}
        names = deploy.expected_names(ReleaseVersion.parse(tag))
        for name in names:
            (self.directory / name).write_text(self.commit if name == "SOURCE_COMMIT" else "b" * 64 if name == "SIGNING_KEY_SHA256" else "fixture")
        (self.directory / "SHA256SUMS").write_text("".join(f"{hashlib.sha256((self.directory/name).read_bytes()).hexdigest()}  {name}\n" for name in sorted(names)))
        self.release["release"]["assets"] = [{"name": p.name, "digest": "sha256:" + hashlib.sha256(p.read_bytes()).hexdigest()} for p in self.directory.iterdir()]

    def test_immutable_beta_assets(self):
        self.assertEqual(deploy.validate(self.release, self.directory, self.commit), "beta")

    def test_wrong_flag_or_mutable_release_rejected(self):
        for key, value in [("prerelease", False), ("draft", True), ("immutable", False)]:
            with self.subTest(key=key):
                old = self.release["release"][key]
                self.release["release"][key] = value
                with self.assertRaises(ValueError):
                    deploy.validate(self.release, self.directory, self.commit)
                self.release["release"][key] = old

    def test_tampered_asset_and_wrong_source_rejected(self):
        with self.assertRaisesRegex(ValueError, "source"):
            deploy.validate(self.release, self.directory, "0" * 40)
        (self.directory / "monitor-bundle.tar.gz").write_text("changed")
        with self.assertRaisesRegex(ValueError, "checksum"):
            deploy.validate(self.release, self.directory, self.commit)

    def test_server_digest_and_unexpected_files_rejected(self):
        self.release["release"]["assets"][0]["digest"] = "sha256:" + "0" * 64
        with self.assertRaisesRegex(ValueError, "digest"):
            deploy.validate(self.release, self.directory, self.commit)
        (self.directory / "unexpected").touch()
        with self.assertRaisesRegex(ValueError, "files"):
            deploy.validate(self.release, self.directory, self.commit)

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
