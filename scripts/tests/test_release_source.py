"""Offline exact-source publication gate; no signing or provider access."""
import hashlib
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import release_source as source


class ReleaseSourceTest(unittest.TestCase):
    def test_wrong_tag_rejected_before_git(self):
        with patch.object(source.subprocess,"check_output") as git:
            for tag in ("v1.1.0","v2.0.0","v2.0.0-beta.2"):
                with self.assertRaisesRegex(ValueError,"Official release blocked"):
                    source.verify_source("a"*40,tag)
            git.assert_not_called()

    def test_exact_checkout_and_dirty_worktree_required(self):
        for replies in ([b"b"*40+b"\n"],[b"a"*40+b"\n",b" M tracked-file\n"]):
            with patch.object(source.subprocess,"check_output",side_effect=replies), \
                    patch.object(source,"catalog_reference") as schema:
                with self.assertRaisesRegex(ValueError,"clean checkout"):
                    source.verify_source("a"*40,"v2.0.0-beta.1")
                schema.assert_not_called()

    def test_catalog_mismatch_refuses_before_trust_and_configuration(self):
        with patch.object(source.subprocess,"check_output",side_effect=[b"a"*40+b"\n",b""]), \
                patch.object(source,"catalog_reference",side_effect=ValueError("catalog source")), \
                patch.object(source,"require_digest") as key:
            with self.assertRaisesRegex(ValueError,"catalog source"):
                source.verify_source("a"*40,"v2.0.0-beta.1")
            key.assert_not_called()

    def test_native_tree_rejects_symlink_mode(self):
        replies=[b"a"*40+b"\n",b"",source.PUBLIC_KEY.read_bytes(),
                 (source.ROOT/"apps/worker/wrangler.jsonc").read_bytes(),
                 b"120000 blob "+b"f"*40+b"\topenwrt/nicx-telemetry/files/usr/lib/nicx-telemetry/common.sh\n"]
        with patch.object(source.subprocess,"check_output",side_effect=replies), \
                patch.object(source,"catalog_reference",return_value=({},{})):
            with self.assertRaisesRegex(ValueError,"unexpected legacy runtime"):
                source.verify_source("a"*40,"v2.0.0-beta.1")
