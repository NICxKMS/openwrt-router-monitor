import copy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import schema_identity as identity


class SchemaIdentityTest(unittest.TestCase):
    def fixture(self, selected=None, changed=None):
        commit = "a" * 40
        def read(args, **kwargs):
            self.assertEqual(args[:2], ["git", "--no-replace-objects"])
            args=args[1:]
            if args[1:3] == ["cat-file", "-t"]:
                self.assertEqual(args[3], commit)
                return b"commit\n"
            self.assertEqual(args[1], "show")
            prefix, path = args[2].split(":", 1)
            self.assertEqual(prefix, commit)
            if path == identity.LINEAGE:
                return json.dumps({"selected_v2": list(identity.SELECTED) if selected is None else selected}).encode()
            self.assertIn(path, ["v2/schema/" + n for n in identity.SELECTED])
            return b"" if changed == "empty" else (path + (" changed" if path == changed else "")).encode()
        return commit, read

    def test_exact_ordered_identity_and_changed_bytes(self):
        commit, read = self.fixture()
        with patch.object(identity.subprocess, "check_output", side_effect=read):
            value = identity.schema_identity(commit)
            self.assertEqual(value["source_commit"], commit)
            self.assertEqual(value["schema_version"], 2)
            self.assertEqual([f["path"] for f in value["files"]], ["v2/schema/"+n for n in identity.SELECTED])
            body = {"schema_version": 2, "files": value["files"]}
            self.assertEqual(value["schema_sha256"], hashlib.sha256(identity.canonical_bytes(body)).hexdigest())
            self.assertEqual(identity.require_schema_identity(value, commit), value)
            for mutation in ("order", "hash", "source", "extra", "protocol"):
                wrong = copy.deepcopy(value)
                if mutation == "order": wrong["files"].reverse()
                elif mutation == "hash": wrong["files"][0]["sha256"] = "0"*64
                elif mutation == "source": wrong["source_commit"] = "b"*40
                elif mutation == "extra": wrong["extra"] = True
                else: wrong["schema_version"] = True
                with self.subTest(mutation=mutation), self.assertRaisesRegex(ValueError, "mismatch"):
                    identity.require_schema_identity(wrong, commit)
        _, changed = self.fixture(changed="v2/schema/compact-live.sql")
        with patch.object(identity.subprocess, "check_output", side_effect=changed):
            self.assertNotEqual(identity.schema_identity(commit)["schema_sha256"], value["schema_sha256"])

    def test_bad_revision_and_unlisted_or_empty_source_fail(self):
        for ref in ("HEAD", "-bad", "a"*39, "A"*40):
            with patch.object(identity.subprocess, "check_output") as call:
                with self.assertRaisesRegex(ValueError, "exact source"):
                    identity.schema_identity(ref)
                call.assert_not_called()
        for selected in (list(reversed(identity.SELECTED)), ["../secret"], [], list(identity.SELECTED)+["extra.sql"]):
            commit, read = self.fixture(selected=selected)
            with patch.object(identity.subprocess, "check_output", side_effect=read):
                with self.assertRaisesRegex(ValueError, "order"):
                    identity.schema_identity(commit)
        commit, read = self.fixture(changed="empty")
        with patch.object(identity.subprocess, "check_output", side_effect=read):
            with self.assertRaisesRegex(ValueError, "Empty"):
                identity.schema_identity(commit)

    def test_actual_committed_selected_schema(self):
        root = identity.ROOT
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
        value = identity.schema_identity(commit)
        self.assertEqual(len(value["files"]), 7)
        for item in value["files"]:
            data = subprocess.check_output(["git", "show", commit + ":" + item["path"]], cwd=root)
            self.assertEqual(item["sha256"], hashlib.sha256(data).hexdigest())

    def test_catalog_reference_is_commit_pinned_and_matches_historical_schema(self):
        root=identity.ROOT
        commit=subprocess.check_output(["git","rev-parse","HEAD"],cwd=root,text=True).strip()
        selected,reference=identity.catalog_reference(commit)
        self.assertEqual(selected["schema_sha256"],reference["schema_sha256"])
        self.assertEqual(reference["reference_source_commit"],identity.REVIEWED_CATALOG_SCHEMA_SOURCE)
        self.assertEqual(hashlib.sha256(identity.canonical_bytes(reference)).hexdigest(),identity.REVIEWED_CATALOG_REFERENCE_SHA256)
        query=subprocess.check_output(["git","show",commit+":scripts/v2-catalog.sql"],cwd=root)
        historical=identity.schema_identity(identity.REVIEWED_CATALOG_SCHEMA_SOURCE)
        for altered in ({**reference,"catalog_sha256":"0"*64},{**reference,"reference_source_commit":"a"*40}):
            with patch.object(identity,"schema_identity",return_value=selected), patch.object(identity.subprocess,"check_output",return_value=json.dumps(altered).encode()):
                with self.assertRaisesRegex(ValueError,"requires qualification"):
                    identity.catalog_reference(commit)
        with patch.object(identity,"schema_identity",return_value=selected), patch.object(identity.subprocess,"check_output",side_effect=[json.dumps(reference).encode(),query+b"changed"]):
            with self.assertRaisesRegex(ValueError,"requires qualification"):
                identity.catalog_reference(commit)
        with patch.object(identity,"schema_identity",side_effect=[selected,{**historical,"files":[]}]), patch.object(identity.subprocess,"check_output",side_effect=[json.dumps(reference).encode(),query]):
            with self.assertRaisesRegex(ValueError,"historical source"):
                identity.catalog_reference(commit)
