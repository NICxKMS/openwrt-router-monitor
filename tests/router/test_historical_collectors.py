"""Verify immutable historical fixture inputs without executing their contents."""
import hashlib
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from historical_collectors import LIBRARY_PINS, PINS, materialize, materialize_library

ROOT = Path(__file__).resolve().parents[2]


class HistoricalCollectors(unittest.TestCase):
    def test_complete_reference_library_matches_all_pins(self):
        with tempfile.TemporaryDirectory() as directory:
            dest = Path(directory) / 'reference'
            self.assertEqual(materialize_library(ROOT, dest), dest)
            self.assertEqual(set(p.name for p in dest.iterdir()), set(LIBRARY_PINS))
            self.assertEqual(len(LIBRARY_PINS), 39)
            self.assertEqual({name: LIBRARY_PINS[name] for name in PINS}, PINS)
            for name, digest in LIBRARY_PINS.items():
                with self.subTest(name=name):
                    self.assertEqual(hashlib.sha256((dest / name).read_bytes()).hexdigest(), digest)

    def test_digest_failure_leaves_no_partial_reference(self):
        with tempfile.TemporaryDirectory() as directory:
            dest = Path(directory) / 'reference'
            valid = b'ordinary fixture data'
            pins = {
                'first.awk': hashlib.sha256(valid).hexdigest(),
                'second.awk': hashlib.sha256(b'expected bytes').hexdigest(),
            }
            with patch('historical_collectors.subprocess.check_output',
                       side_effect=[valid, b'different bytes']):
                with self.assertRaisesRegex(ValueError, 'second.awk'):
                    materialize(ROOT, dest, pins)
            self.assertFalse(dest.exists())

    def test_existing_reference_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            dest = Path(directory) / 'reference'
            dest.mkdir()
            target = dest / 'first.awk'
            target.write_bytes(b'existing fixture')
            valid = b'new fixture'
            pins = {'first.awk': hashlib.sha256(valid).hexdigest()}
            with patch('historical_collectors.subprocess.check_output', return_value=valid):
                with self.assertRaises(FileExistsError):
                    materialize(ROOT, dest, pins)
            self.assertEqual(target.read_bytes(), b'existing fixture')

    def test_missing_reference_fails_with_full_checkout_guidance(self):
        with tempfile.TemporaryDirectory() as directory:
            dest = Path(directory) / 'reference'
            with patch('historical_collectors.subprocess.check_output',
                       side_effect=subprocess.CalledProcessError(128, ['git'])):
                with self.assertRaisesRegex(ValueError, 'full Git checkout'):
                    materialize(ROOT, dest, {'first.awk': '0' * 64})
            self.assertFalse(dest.exists())
