"""Private update preparation contract; no live provider or GitHub calls."""
import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from release_version import ReleaseVersion


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / filename)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class PrivatePreviewPreparation(unittest.TestCase):
    def test_distinct_update_policy(self):
        update = ReleaseVersion.parse("v2.0.0-alpha.2")
        update.require_private_alpha_update()
        self.assertEqual(update.apk_version, "2.0.0_alpha2-r1")
        for tag in ("v2.0.0-alpha.1", "v2.0.0-beta.1", "v2.0.0", "v2.1.0-alpha.2"):
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                ReleaseVersion.parse(tag).require_private_alpha_update()
        for gate in (update.require_official_release, update.require_local_alpha_release):
            with self.assertRaises(ValueError):
                gate()

    def test_update_source_uses_exact_gate_and_rejects_stale_tip(self):
        gate = load("gate", "check-alpha-integration.py")
        commit = "a" * 40
        with patch.object(gate, "_verify_exact_source", return_value={}) as source, \
                patch.object(gate, "remote_head", return_value=["b" * 40, "refs/heads/" + gate.BRANCH]), \
                patch.object(gate.subprocess, "check_output") as gh:
            with self.assertRaisesRegex(ValueError, "current integration tip"):
                gate.qualify(commit, "123", "v2.0.0-alpha.2")
            source.assert_called_once_with(commit)
            gh.assert_not_called()

    def test_wrong_stage_stops_before_build(self):
        prep = load("prep", "private-preview-prepare.py")
        with patch.object(prep, "load") as loader:
            with self.assertRaises(ValueError):
                prep.prepare("a"*40, "123", "v2.0.0-alpha.1")
            loader.assert_not_called()

    def test_alpha21_rehearsal_accepts_only_pinned_candidate_and_keeps_no_live_side_effect(self):
        prep = load("prep", "private-preview-prepare.py")
        tag = "v2.1.0-alpha.1"
        commit = "a" * 40
        with patch.object(prep, "load") as load_gate, \
                patch.object(prep, "rehearse_web",
                             return_value="https://beta.router.nicx.me") as rehearsal:
            gate = load_gate.return_value
            gate.qualify.return_value = {"schema_sha256": "test-only", "ci_attempt": 1}
            result = prep.prepare(commit, "123", tag)
        self.assertEqual(result["apk_version"], "2.1.0_alpha1-r1")
        self.assertEqual(result["scope"], "offline rehearsal only; no signing, installation or activation")
        self.assertTrue(result["preview_dry_run"])
        self.assertEqual(gate.qualify.call_count, 2)
        rehearsal.assert_called_once_with()
        with self.assertRaises(ValueError):
            ReleaseVersion.parse(tag).require_private_alpha_update()

    def test_rechecks_source_after_real_web_build_boundary(self):
        prep = load("prep", "private-preview-prepare.py")
        gate = load("gate", "check-alpha-integration.py")
        identity = {"ci_attempt": 1}
        with patch.object(prep, "load", return_value=gate), \
                patch.object(gate, "qualify", side_effect=[identity, {"ci_attempt": 2}]) as qualify, \
                patch.object(prep, "rehearse_web", return_value="https://beta.router.nicx.me") as build:
            with self.assertRaisesRegex(ValueError, "changed during"):
                prep.prepare("a"*40, "123", "v2.0.0-alpha.2")
            build.assert_called_once_with()
            self.assertEqual([c.args for c in qualify.call_args_list], [("a"*40, "123", "v2.0.0-alpha.2")]*2)

    def test_workflow_is_secretless_and_branch_only(self):
        source = (ROOT / ".github/workflows/monitor-preview-update.yml").read_text()
        workflow = yaml.load(source, Loader=yaml.BaseLoader)
        self.assertEqual(workflow["on"]["push"]["branches"], ["beta-integration/v2"])
        self.assertEqual(set(workflow["on"]), {"push", "workflow_dispatch"})
        self.assertEqual(set(workflow["jobs"]), {"prepare"})
        job = workflow["jobs"]["prepare"]
        self.assertEqual(job["if"], "github.repository == 'NICxKMS/openwrt-router-monitor' && github.ref == 'refs/heads/beta-integration/v2'")
        self.assertNotIn("environment", job)
        for text in ("secrets.", "CLOUDFLARE_API_TOKEN", "SUPABASE_DB_URL", "upload-artifact",
                     "wrangler preview", "release publish"):
            self.assertNotIn(text, source)
        self.assertIn('--source-commit "$GITHUB_SHA" --wait-for-ci', source)
        self.assertIn("scripts/check-alpha-integration.py", source)
        self.assertEqual(job["timeout-minutes"], "60")
        self.assertEqual(workflow["permissions"], {"contents": "read", "actions": "read"})
        self.assertIn("scripts/private-preview-prepare.py", source)
