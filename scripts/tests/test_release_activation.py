"""Local workflow contract checks; never dispatch Actions or contact a provider."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest
import yaml

ROOT = Path(__file__).resolve().parents[2]


class ReleaseActivationTest(unittest.TestCase):
    def setUp(self):
        self.workflow = (ROOT / ".github/workflows/monitor-release.yml").read_text()
        self.verify_job, self.deploy_job = self.workflow.split("\n  deploy:\n", 1)
        self.dispatch_gate = (
            "github.event_name == 'workflow_dispatch' && "
            "github.ref_type == 'tag' && inputs.activate == true"
        )

    def assert_required_activation_steps(self, workflow):
        # BaseLoader preserves GitHub expressions and YAML booleans as text.
        jobs = yaml.load(workflow, Loader=yaml.BaseLoader)["jobs"]
        deploy = jobs["deploy"]
        self.assertEqual(deploy.get("needs"), "verify")
        self.assertEqual(deploy.get("if"), self.dispatch_gate)
        self.assertIn(deploy.get("continue-on-error", "false"), ("false", "False"))
        steps = deploy["steps"]
        required = ["Download and revalidate release", "Refuse superseded releases",
                    "Verify target environment and database", "Deploy exact release bundle"]
        indexes=[]
        for name in required:
            matches=[(i,step) for i,step in enumerate(steps) if step.get("name")==name]
            self.assertEqual(len(matches),1)
            index,step=matches[0];indexes.append(index)
            self.assertIn(step.get("if","success()"),("success()", "${{ success() }}"))
            self.assertIn(step.get("continue-on-error","false"),("false","False"))
        self.assertEqual(indexes,sorted(indexes))
        self.assertIn("release-environment.py", steps[indexes[2]]["run"])
        self.assertIn("wrangler deploy", steps[indexes[3]]["run"])

    def test_required_activation_checks_and_failure_propagation(self):
        self.assert_required_activation_steps(self.workflow)
        for name in ("Verify target environment and database","Deploy exact release bundle"):
            for override in ("if: ${{ false }}","continue-on-error: true"):
                with self.subTest(step=name,override=override), self.assertRaises(AssertionError):
                    self.assert_required_activation_steps(self.workflow.replace(
                        "      - name: "+name+"\n","      - name: "+name+"\n        "+override+"\n",1))

    def test_published_event_has_only_verification_job(self):
        self.assertIn("  release:\n    types: [published]", self.workflow)
        self.assertIn("  workflow_dispatch:\n    inputs:\n      activate:", self.workflow)
        self.assertIn("        type: boolean\n        required: true\n        default: false", self.workflow)
        self.assertIn("    if: github.event_name == 'release' || (" + self.dispatch_gate + ")", self.verify_job)
        self.assertEqual(re.findall(r"^    if: (.+)$", self.deploy_job, re.M), [self.dispatch_gate])
        self.assertIn("    needs: verify", self.deploy_job)
        # No protected environment/hosted credentials/hosted steps in the
        # publication-capable job. GitHub release asset reads are separate.
        for text in ("    environment:", "secrets.", "release-environment.py",
                     "cloud-smoke.mjs", "wrangler deploy", "wrangler preview",
                     "SUPABASE_DB_URL", "CLOUDFLARE_API_TOKEN"):
            self.assertNotIn(text, self.verify_job)
        self.assertIn("pnpm preflight && pnpm typecheck && pnpm test", self.verify_job)

    def test_explicit_activation_preserves_readiness_and_release_identity(self):
        self.assertIn("release_id: ${{ steps.release.outputs.release_id }}", self.verify_job)
        self.assertIn("RELEASE_ID: ${{ needs.verify.outputs.release_id }}", self.deploy_job)
        self.assertIn('(.release.id | tostring) == $id', self.deploy_job)
        self.assertIn('.release.immutable == true and .release.draft == false', self.deploy_job)
        self.assertIn('test "$(git rev-parse HEAD)" = "$EXPECTED_COMMIT"', self.deploy_job)
        self.assertIn('test "$GITHUB_SHA" = "$EXPECTED_COMMIT"', self.deploy_job)
        self.assertIn("environment: ${{ needs.verify.outputs.channel == 'beta' && 'preview' || 'production' }}", self.deploy_job)
        checks = ["Download and revalidate release", "Refuse superseded releases",
                  "Verify target environment and database", "Deploy exact release bundle"]
        self.assertEqual(sorted(self.deploy_job.index(x) for x in checks),
                         [self.deploy_job.index(x) for x in checks])
        for marker in ("release-deploy.py", "monitor-bundle.py unpack",
                       "release-current.py", "release-environment.py",
                       "SIGNING_KEY_SHA256", "SUPABASE_DB_CA", "cloud-smoke.mjs"):
            self.assertIn(marker, self.deploy_job)
        # Every publication path checks exact source and independent trust; activation remains separate.
        self.assertLess(self.verify_job.index("release_version.py --official-release"),
                        self.verify_job.index("gh api"))
        self.assertIn("git merge-base --is-ancestor", self.verify_job)
        self.assertIn("branch=main&event=push&head_sha=$commit&status=success", self.verify_job)
        for job in (self.verify_job,self.deploy_job):
            self.assertLess(job.index("release_source.py"),job.index("release-deploy.py"))
            self.assertLess(job.index("release_trust.py"),job.index("release-deploy.py"))
            self.assertIn('--apk-bin "$RUNNER_TEMP/apk.static"',job)
            self.assertNotIn("--trusted-public-key",job)
            self.assertNotIn("--trusted-fingerprint",job)

    @unittest.skipUnless(shutil.which("jq") and shutil.which("bash"), "jq and bash are required for deployment shell fixtures")
    def test_actual_shell_preflight_rejects_publication_branch_and_unconfirmed_dispatch(self):
        # Execute only the real local preflight prefix before the first gh API
        # command; no fake provider, secrets, release, or network operation.
        start = self.deploy_job.index("      - name: Download and revalidate release")
        block = self.deploy_job[start:].split("        run: |\n", 1)[1]
        lines = []
        for line in block.splitlines():
            if line.startswith("          python3 -B scripts/release_source.py "):
                break
            self.assertTrue(line.startswith("          "))
            lines.append(line[10:])
        self.assertEqual(lines[-1], 'test "$GITHUB_SHA" = "$EXPECTED_COMMIT"')
        program = "\n".join(lines) + '\nprintf "local activation preflight passed\\n"\n'
        sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
        with tempfile.TemporaryDirectory() as temp:
            event = Path(temp, "event.json")
            for name, kind, confirm, ref, expected_commit, ok in (
                ("release", "tag", True, "v2.0.0-beta.1", sha, False),
                ("release", "tag", True, "v2.0.0", sha, False),
                ("workflow_dispatch", "branch", True, "v2.0.0-beta.1", sha, False),
                ("workflow_dispatch", "tag", False, "v2.0.0-beta.1", sha, False),
                ("workflow_dispatch", "tag", None, "v2.0.0-beta.1", sha, False),
                ("workflow_dispatch", "tag", 1, "v2.0.0-beta.1", sha, False),
                ("workflow_dispatch", "tag", "TRUE", "v2.0.0-beta.1", sha, False),
                ("workflow_dispatch", "tag", True, "wrong-tag", sha, False),
                ("workflow_dispatch", "tag", True, "v2.0.0-beta.1", "0"*40, False),
                ("workflow_dispatch", "tag", True, "v2.0.0-beta.1", sha, True),
                ("workflow_dispatch", "tag", "true", "v2.0.0-beta.1", sha, True),
            ):
                with self.subTest(name=name, kind=kind, confirm=confirm, ref=ref, commit=expected_commit):
                    event.write_text(json.dumps({"inputs": {} if confirm is None else {"activate": confirm}}))
                    env = {k: v for k, v in os.environ.items() if k in ("PATH", "LANG", "LC_ALL")}
                    env.update(GITHUB_EVENT_NAME=name, GITHUB_REF_TYPE=kind,
                               GITHUB_REF_NAME=ref, RELEASE_TAG="v2.0.0-beta.1",
                               GITHUB_EVENT_PATH=str(event), EXPECTED_COMMIT=expected_commit,
                               GITHUB_SHA=sha)
                    result = subprocess.run(["bash", "-c", program], cwd=ROOT, env=env,
                                            capture_output=True, text=True, timeout=5)
                    self.assertEqual(result.returncode == 0, ok, result.stderr)
                    self.assertEqual("local activation preflight passed" in result.stdout, ok)
