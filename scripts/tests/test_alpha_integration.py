"""First Alpha exact-source, channel and integration gates; no network or signing."""
import importlib.util
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
spec = importlib.util.spec_from_file_location("alpha_gate", SCRIPTS / "check-alpha-integration.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
from release_version import ReleaseVersion


class AlphaIntegrationTest(unittest.TestCase):
    def setUp(self):
        self.commit = "a" * 40
        self.run = dict(head_sha=self.commit, head_branch=gate.BRANCH,
                        event="push", status="completed", conclusion="success",
                        path=".github/workflows/ci.yml", repository={"full_name":gate.REPO})
        self.jobs = [dict(name=name, head_sha=self.commit, status="completed",
                          conclusion="success") for name in gate.REQUIRED_JOBS]

    def check(self, run=None, jobs=None):
        jobs = self.jobs if jobs is None else jobs
        gate.check_ci(self.commit, self.run if run is None else run,
                      {"total_count":len(jobs),"jobs":jobs})

    def test_exact_push_and_all_execution_jobs(self):
        self.check()
        for field, value in (("event","pull_request"),("head_branch","main"),
                             ("head_sha","b"*40),("conclusion","failure"),
                             ("status","in_progress"),("path",".github/workflows/other.yml"),
                             ("repository",{"full_name":"other/repo"})):
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.check({**self.run,field:value})
        for result in ("failure","skipped","cancelled"):
            with self.subTest(result=result), self.assertRaises(ValueError):
                self.check(jobs=[{**self.jobs[0],"conclusion":result},*self.jobs[1:]])
        with self.assertRaises(ValueError):
            self.check(jobs=self.jobs[:-1])
        with self.assertRaises(ValueError):
            self.check(jobs=[self.jobs[1],*self.jobs[1:]])

    def test_stale_tip_refused_before_ci(self):
        with patch.object(gate,"verify_local_alpha_source",return_value={}), \
                patch.object(gate,"remote_head",return_value=["b"*40,"refs/heads/"+gate.BRANCH]), \
                patch.object(gate.subprocess,"check_output") as gh:
            with self.assertRaisesRegex(ValueError,"current integration tip"):
                gate.qualify(self.commit,"123")
            gh.assert_not_called()

    def test_local_alpha_does_not_expand_official_policy(self):
        version = ReleaseVersion.parse(gate.TAG)
        version.require_local_alpha_release()
        self.assertEqual(version.apk_version,"2.0.0_alpha1-r1")
        with self.assertRaisesRegex(ValueError,"Official release blocked"):
            version.require_official_release()
        for tag in ("v2.0.0-alpha.2","v2.1.0-alpha.1","v2.0.0-beta.1","v2.0.0"):
            with self.subTest(tag=tag), self.assertRaisesRegex(ValueError,"Local Alpha"):
                ReleaseVersion.parse(tag).require_local_alpha_release()
