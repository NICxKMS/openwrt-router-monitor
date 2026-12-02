"""Test pinned source verification independently of the native runtime."""
import hashlib
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "oracle_fixtures", Path(__file__).with_name("oracle-fixtures.py")
)
ORACLES = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ORACLES)
REPO = Path(__file__).resolve().parents[2]


class Fixtures(unittest.TestCase):
    def test_materialize_exact_seven(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "oracle"
            self.assertEqual(ORACLES.materialize(REPO, dest), 7)
            paths = {p.relative_to(dest).as_posix() for p in dest.rglob("*") if p.is_file()}
            self.assertEqual(paths, set(ORACLES.PINS))
            for name, (_, digest) in ORACLES.PINS.items():
                self.assertEqual(hashlib.sha256((dest / name).read_bytes()).hexdigest(), digest)
            with self.assertRaises(ValueError):
                ORACLES.materialize(REPO, dest)

    def test_existing_symlink_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dest = root / "oracle"
            dest.symlink_to(root / "absent")
            with self.assertRaises(ValueError):
                ORACLES.materialize(REPO, dest)
            self.assertTrue(dest.is_symlink())

    def test_missing_history_no_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "oracle"
            with patch.object(ORACLES, "git", side_effect=subprocess.CalledProcessError(1, "git")):
                with self.assertRaises(subprocess.CalledProcessError):
                    ORACLES.materialize(REPO, dest)
            self.assertFalse(dest.exists())

    def test_wrong_blob_no_materialization(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "oracle"
            with patch.object(ORACLES, "git", return_value=b"wrong"):
                with self.assertRaisesRegex(ValueError, "blob mismatch"):
                    ORACLES.materialize(REPO, dest)
            self.assertFalse(dest.exists())

    def test_wrong_digest_no_materialization(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "oracle"
            blob = next(iter(ORACLES.PINS.values()))[0]
            with patch.object(ORACLES, "git", side_effect=[blob.encode(), b"wrong"]):
                with self.assertRaisesRegex(ValueError, "digest mismatch"):
                    ORACLES.materialize(REPO, dest)
            self.assertFalse(dest.exists())


if __name__ == "__main__":
    unittest.main()
