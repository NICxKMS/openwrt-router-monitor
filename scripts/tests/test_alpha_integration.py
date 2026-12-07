"""First Alpha exact-source, channel and integration gates; no network or signing."""
import importlib.util
import json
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

    def test_wait_retries_transient_failure_and_selects_exact_run(self):
        run = {**self.run, "id": 123}
        with patch.object(gate.subprocess, "check_output", side_effect=[
            subprocess.TimeoutExpired("gh", 30), b'{"workflow_runs":[]}',
            json.dumps({"workflow_runs":[{**run, "status":"in_progress"}]}).encode(),
            json.dumps({"workflow_runs":[run]}).encode()]) as api, \
                patch.object(gate.time, "sleep") as sleep:
            self.assertEqual(gate.wait_for_ci(self.commit), "123")
            self.assertEqual(sleep.call_count, 3)
            self.assertTrue(all(self.commit in c.args[0][-1] for c in api.call_args_list))

    def test_wait_rejects_wrong_identity_and_completed_failure(self):
        for patch_fields in ({"head_sha":"b"*40}, {"id":True}, {"conclusion":"failure"}):
            with self.subTest(fields=patch_fields), \
                    patch.object(gate.subprocess,"check_output",return_value=json.dumps(
                        {"workflow_runs":[{**self.run,"id":123,**patch_fields}]}).encode()), \
                    self.assertRaises(ValueError):
                gate.wait_for_ci(self.commit)

    def test_wait_respects_total_deadline(self):
        with patch.object(gate.time,"monotonic",side_effect=[0,0,9,10]), \
                patch.object(gate.time,"sleep") as sleep, \
                patch.object(gate.subprocess,"check_output",return_value=b'{"workflow_runs":[]}') as api:
            with self.assertRaisesRegex(ValueError,"Timed out"):
                gate.wait_for_ci(self.commit,wait_seconds=10)
            self.assertEqual(api.call_args.kwargs["timeout"],10)
            sleep.assert_called_once_with(1)

    def test_qualification_rejects_attempt_change_after_job_verification(self):
        run = {**self.run,"id":123,"run_attempt":1}
        jobs = {"total_count":len(self.jobs),"jobs":self.jobs}
        with patch.object(gate,"verify_local_alpha_source",return_value={"schema_sha256":"fixture"}), \
                patch.object(gate,"remote_head",return_value=[self.commit,"refs/heads/"+gate.BRANCH]), \
                patch.object(gate.subprocess,"check_output",side_effect=[
                    json.dumps(run),json.dumps(jobs),json.dumps({**run,"run_attempt":2})]):
            with self.assertRaisesRegex(ValueError,"CI attempt changed"):
                gate.qualify(self.commit,"123")

    def test_private_sameboot_alpha_gate_is_exact_and_ci_remains_mandatory(self):
        # The owner-approved tag expands *only* source+push-CI qualification.
        self.assertEqual(gate.SAMEBOOT_TAG, "v2.1.0-alpha.1")
        self.assertIsNone(gate.check_private_activation_tag(gate.SAMEBOOT_TAG))
        for bad in (
            "v2.1.0-alpha.2", "v2.1.1-alpha.1", "v2.2.0-alpha.1",
            "v2.1.0-beta.1", "v2.1.0", "v2.0.0-alpha.1",
            "v3.1.0-alpha.1", "v2.1.0-alpha.01",
        ):
            with self.subTest(tag=bad), self.assertRaises(ValueError):
                gate.check_private_activation_tag(bad)
        # Existing 2.0-alpha.2 same-Beta private updates remain supported.
        self.assertIsNone(gate.check_private_activation_tag("v2.0.0-alpha.2"))
        run = {**self.run, "id": 123, "run_attempt": 1}
        jobs = {"total_count":len(self.jobs), "jobs":self.jobs}
        with patch.object(gate,"_verify_exact_source",return_value={"schema_sha256":"scoped-v2"}), \
             patch.object(gate,"verify_local_alpha_source") as old_first, \
             patch.object(gate,"remote_head",return_value=[self.commit,"refs/heads/"+gate.BRANCH]) as remote, \
             patch.object(gate.subprocess,"check_output",side_effect=[
                 json.dumps(run), json.dumps(jobs), json.dumps(run), ]):
            got = gate.qualify(self.commit,"123",gate.SAMEBOOT_TAG)
            self.assertEqual(got["release_tag"],gate.SAMEBOOT_TAG)
            self.assertEqual(got["source_commit"],self.commit)
            self.assertEqual(got["ci_run"],"123")
            self.assertEqual(got["schema_sha256"],"scoped-v2")
            old_first.assert_not_called()
            self.assertEqual(remote.call_count,2)
        # A green Alpha2 CI run for a DIFFERENT SHA can never qualify 2.1.
        wrong = {**run, "head_sha":"b"*40}
        with patch.object(gate,"_verify_exact_source",return_value={"schema_sha256":"scoped-v2"}), \
             patch.object(gate,"remote_head",return_value=[self.commit,"refs/heads/"+gate.BRANCH]), \
             patch.object(gate.subprocess,"check_output",return_value=json.dumps(wrong)):
            with self.assertRaises(ValueError):
                gate.qualify(self.commit,"123",gate.SAMEBOOT_TAG)
        self.assertTrue(gate.TAG != gate.SAMEBOOT_TAG)
        for m in (
            ReleaseVersion.parse(gate.SAMEBOOT_TAG).require_official_release,
            ReleaseVersion.parse(gate.SAMEBOOT_TAG).require_private_alpha_update,
            ReleaseVersion.parse(gate.SAMEBOOT_TAG).require_local_alpha_release,
        ):
            with self.assertRaises(ValueError):
                m()

    def test_local_alpha_does_not_expand_official_policy(self):
        version = ReleaseVersion.parse(gate.TAG)
        version.require_local_alpha_release()
        self.assertEqual(version.apk_version,"2.0.0_alpha1-r1")
        with self.assertRaisesRegex(ValueError,"Official release blocked"):
            version.require_official_release()
        for tag in ("v2.0.0-alpha.2","v2.1.0-alpha.1","v2.0.0-beta.1","v2.0.0"):
            with self.subTest(tag=tag), self.assertRaisesRegex(ValueError,"Local Alpha"):
                ReleaseVersion.parse(tag).require_local_alpha_release()
