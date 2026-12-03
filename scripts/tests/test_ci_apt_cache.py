"""Local tests for the optional archive cache (never run sudo or network I/O)."""
import hashlib
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("ci_apt_cache", ROOT / "scripts/ci-apt-cache.py")
cache = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cache)


class AptCacheTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.path = self.root / "fixture_1%3a2.3-4_amd64.deb"
        self.payload = b"fixture archive bytes"
        self.path.write_bytes(self.payload)

    def metadata(self, **changes):
        fields = {"Package": "fixture", "Version": "1:2.3-4", "Architecture": "amd64",
                  "Size": str(len(self.payload)), "SHA256": hashlib.sha256(self.payload).hexdigest()}
        fields.update(changes)
        return subprocess.CompletedProcess([], 0, stdout="\n".join(f"{k}: {v}" for k, v in fields.items()), stderr="")

    def test_exact_version_and_sha256(self):
        with patch.object(cache.subprocess, "run", return_value=self.metadata()) as command:
            self.assertTrue(cache.valid_archive(self.path))
            self.assertEqual(command.call_args.args[0], ["apt-cache", "show", "fixture:amd64=1:2.3-4"])

    def test_rejects_wrong_hash_size_identity_and_missing_index(self):
        for metadata in (self.metadata(SHA256="0"*64), self.metadata(Size="1"),
                         self.metadata(Version="2.3-4"), self.metadata(Architecture="arm64"),
                         self.metadata(Package="other"),
                         subprocess.CompletedProcess([], 100, stdout="", stderr="missing")):
            with self.subTest(metadata=metadata), patch.object(cache.subprocess, "run", return_value=metadata):
                self.assertFalse(cache.valid_archive(self.path))

    def test_symlinks_and_bad_names_are_never_read(self):
        symlink = self.root / "alias_1_amd64.deb"
        symlink.symlink_to(self.path)
        bad = self.root / "not-an-archive.deb"
        bad.write_bytes(self.payload)
        with patch.object(cache.subprocess, "run") as command:
            self.assertFalse(cache.valid_archive(symlink))
            self.assertFalse(cache.valid_archive(bad))
            command.assert_not_called()

    def test_restore_does_not_install_without_fresh_index(self):
        with patch.object(cache.subprocess, "run", return_value=subprocess.CompletedProcess([], 100)) as command:
            cache.restore(self.root)
            self.assertEqual(command.call_count, 1)
            self.assertEqual(command.call_args.args[0], ["sudo", "apt-get", "update", "-o", "APT::Update::Error-Mode=any"])

    def test_restore_uses_only_authenticated_archive(self):
        with patch.object(cache.subprocess, "run", side_effect=[subprocess.CompletedProcess([], 0), self.metadata(), subprocess.CompletedProcess([], 0)]) as command:
            cache.restore(self.root)
            self.assertEqual(command.call_args.args[0], ["sudo", "install", "-m", "0644", "--", str(self.path), str(cache.ARCHIVES / self.path.name)])

    def test_cache_budget_and_stale_versions(self):
        target = self.root / "target"
        target.mkdir()
        stale = target / "old_1_amd64.deb"
        stale.write_bytes(b"old")
        second = self.root / "second_1_amd64.deb"
        second.write_bytes(self.payload)
        # Both archives are individually valid and fit the cap; only one fits
        # the aggregate cap. Mock authentication to isolate the budget logic.
        with patch.object(cache, "ARCHIVES", self.root), \
             patch.object(cache, "MAX_BYTES", len(self.payload)), \
             patch.object(cache, "valid_archive", return_value=True) as valid:
            cache.collect(target)
        self.assertEqual([p.name for p in target.iterdir()], [self.path.name])
        self.assertEqual((target / self.path.name).read_bytes(), self.payload)
        valid.assert_called_once_with(self.path)

    def test_restore_obeys_aggregate_budget(self):
        second = self.root / "second_1_amd64.deb"
        second.write_bytes(self.payload)
        with patch.object(cache, "MAX_BYTES", len(self.payload)), \
             patch.object(cache, "valid_archive", return_value=True) as valid, \
             patch.object(cache.subprocess, "run", return_value=subprocess.CompletedProcess([], 0)) as command:
            cache.restore(self.root)
        valid.assert_called_once_with(self.path)
        self.assertEqual(command.call_count, 2)
        self.assertEqual(command.call_args.args[0][-2:], [str(self.path), str(cache.ARCHIVES / self.path.name)])
