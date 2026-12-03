"""Local integration CI contract checks."""
import json
import os
import subprocess
from pathlib import Path
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]


class IntegrationCI(unittest.TestCase):
    def setUp(self):
        self.ci = yaml.load((ROOT / ".github/workflows/ci.yml").read_text(), Loader=yaml.BaseLoader)
        self.release = yaml.load((ROOT / ".github/workflows/monitor-release.yml").read_text(), Loader=yaml.BaseLoader)

    def test_exact_integration_push_and_pr_checks(self):
        self.assertEqual(set(self.ci["on"]["push"]["branches"]), {"main", "beta-integration/v2"})
        self.assertIn("pull_request", self.ci["on"])
        self.assertNotIn("pull_request_target", self.ci["on"])
        self.assertEqual(self.ci["permissions"], {"contents": "read"})
        self.assertEqual(self.ci["jobs"]["verify"]["name"], "Required repository checks")
        self.assertNotIn("environment", self.ci["jobs"]["verify"])
        self.assertNotIn("push", self.release["on"])
        self.assertNotIn("pull_request", self.release["on"])

    def test_required_gate_covers_all_execution_jobs(self):
        jobs = self.ci["jobs"]
        gate = jobs["verify"]
        required = {"application", "historical-database", "router", "native",
                    "postgres", "browser", "historical-dashboard", "luci-browser"}
        self.assertEqual(set(jobs) - {"verify"}, required)
        self.assertEqual(set(gate["needs"]), required)
        self.assertEqual(len(gate["needs"]), len(required))
        self.assertEqual(gate["if"], "${{ always() }}")
        for name in required:
            job = jobs[name]
            self.assertEqual(job["runs-on"], "ubuntu-26.04")
            for key in ("if", "needs", "continue-on-error", "environment", "permissions"):
                self.assertNotIn(key, job, name)
            for step in job["steps"]:
                self.assertNotIn("if", step, name)
                self.assertNotIn("continue-on-error", step, name)

    def test_gate_fails_closed(self):
        gate = self.ci["jobs"]["verify"]
        step, = gate["steps"]
        self.assertEqual(step["env"]["JOB_RESULTS"], "${{ toJSON(needs) }}")
        results = {name: {"result": "success"} for name in gate["needs"]}
        def status(payload):
            return subprocess.run(["bash", "-c", step["run"]],
                                  env={**os.environ, "JOB_RESULTS": json.dumps(payload)},
                                  capture_output=True).returncode
        self.assertEqual(status(results), 0)
        for name in results:
            for result in ("failure", "cancelled", "skipped"):
                self.assertNotEqual(status({**results, name: {"result": result}}), 0)
        self.assertNotEqual(status({}), 0)
        self.assertNotEqual(status(dict(list(results.items())[1:])), 0)

    def test_test_inventory_and_setup(self):
        jobs = self.ci["jobs"]
        scripts = json.loads((ROOT / "package.json").read_text())["scripts"]
        runner = "node tests/browser/historical-dashboard-fixtures.mjs"
        self.assertEqual(scripts["test:historical:dashboard"], runner + " --unit")
        self.assertEqual(scripts["test:historical:browser"], runner + " --browser")
        inventory = {
            "application": ["python3 -B -m unittest discover -s scripts/tests -v",
                            "node --test scripts/tests/cloud-smoke.test.mjs",
                            "pnpm preflight", "python3 -B scripts/preview-config.py --check",
                            "pnpm test", "pnpm typecheck"],
            "historical-database": ["pnpm test:historical:worker", "pnpm test:database",
                                    "pnpm test:historical:database"],
            "router": ["python3 tests/router/run_shard.py ${{ matrix.shard }}"],
            "native": ["pnpm test:native"],
            "browser": ["pnpm test:browser --project=${{ matrix.project }}"],
            "historical-dashboard": ["pnpm test:historical:dashboard", "pnpm test:historical:browser"],
            "luci-browser": ["node tests/router/luci-browser.cjs",
                             "node tests/browser/luci-native-health.cjs",
                             "node tests/browser/luci-presets.cjs"],
        }
        all_commands = [step.get("run", "") for name, job in jobs.items()
                        if name != "verify" for step in job["steps"]]
        for name, expected in inventory.items():
            steps = jobs[name]["steps"]
            commands = [step.get("run", "") for step in steps]
            for command in expected:
                self.assertEqual(commands.count(command), 1, name)
                self.assertEqual(all_commands.count(command), 1, name)
                self.assertLess(commands.index("pnpm install --frozen-lockfile"), commands.index(command))
                if command.startswith("pnpm test:historical:") and name == "historical-dashboard":
                    self.assertEqual(steps[commands.index(command)]["env"], {"NICX_HISTORICAL_DEPS_ONLINE": "1"})
        self.assertNotIn("pnpm test:browser:v2", all_commands)
        self.assertNotIn("pnpm test:browser", all_commands)
        self.assertEqual(jobs["router"]["strategy"], {"fail-fast": "false", "matrix": {"shard": ["management", "v2-lifecycle", "v2-remaining"]}})
        self.assertNotIn("pnpm test:router", all_commands)
        browser = jobs["browser"]
        self.assertEqual(browser["strategy"], {"fail-fast": "false", "matrix": {"project": ["desktop", "mobile"]}})
        for name in ("browser", "historical-dashboard", "luci-browser"):
            commands = [step.get("run", "") for step in jobs[name]["steps"]]
            chromium = commands.index("pnpm exec playwright install --with-deps --only-shell chromium")
            for command in inventory[name]:
                self.assertLess(chromium, commands.index(command))
        for name in ("router", "native", "historical-database"):
            steps = jobs[name]["steps"]
            tools = next(i for i, step in enumerate(steps) if step.get("name") == "Prepare router test tools")
            self.assertIn("scripts/build-test-jshn.sh", steps[tools]["run"])
            self.assertIn("NICX_TEST_STAGING", steps[tools]["run"])
            self.assertLess(tools, len(steps) - 1)
            if name == "native":
                for package in ("libcurl4-openssl-dev", "zlib1g-dev", "libssl-dev", "openssl"):
                    self.assertIn(package, steps[tools]["run"])
        historical = jobs["historical-database"]["steps"]
        export = next(i for i, step in enumerate(historical) if "export_sample.py" in step.get("run", ""))
        database = next(i for i, step in enumerate(historical) if step.get("run") == "pnpm test:historical:database")
        self.assertLess(export, database)
        self.assertEqual(historical[database]["env"]["NICX_AGENT_SAMPLE"], "${{ runner.temp }}/nicx-agent-fixture.json")
        postgres = jobs["postgres"]["steps"]
        install = next(i for i, step in enumerate(postgres) if step.get("name") == "Install native PostgreSQL 17 test binaries")
        races = next(i for i, step in enumerate(postgres) if "pnpm test:v2:postgres" in step.get("run", ""))
        self.assertLess(install, races)
        self.assertIn("postgresql-17", postgres[install]["run"])
        self.assertEqual(postgres[races]["env"]["NICX_PG_BIN"], "/usr/lib/postgresql/17/bin")
        self.assertEqual(postgres[races]["env"]["NICX_PG_SHARE"], "/usr/share/postgresql/17")
        commands = [step.get("run", "") for step in jobs["application"]["steps"]]
        build = next(command for command in commands if "exec vite build" in command)
        self.assertEqual(build.count("exec vite build"), 1)
        self.assertEqual(build.count("pnpm --filter @nicx/worker build"), 1)
        self.assertNotIn("VITE_EXPERIMENTAL_V2", build)
        preview = next(command for command in commands if "wrangler deploy --config" in command)
        self.assertIn("--dry-run", preview)
        self.assertLess(commands.index(build), commands.index(preview))
        for name, job in jobs.items():
            if name == "verify":
                continue
            checkout = next(step for step in job["steps"] if step.get("uses", "").startswith("actions/checkout@"))
            self.assertEqual(checkout["with"]["fetch-depth"], "0")
            self.assertEqual(checkout["with"]["persist-credentials"], "false")


    def test_router_partition_inventory(self):
        import sys
        router = ROOT / "tests/router"
        command = [sys.executable, str(router / "run_shard.py")]
        groups = [
            subprocess.check_output([*command, name, "--list"], text=True).splitlines()
            for name in ("management", "v2-lifecycle", "v2-remaining")
        ]
        self.assertTrue(all(groups))
        combined = [case for group in groups for case in group]
        self.assertEqual(len(combined), len(set(combined)))
        # Independent discovery, in a separate process, prevents test module
        # names from colliding with the contract suite's own modules.
        source = r"""
import unittest
def ids(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from ids(item)
        else:
            yield item.id()
loader = unittest.TestLoader()
suite = loader.discover(".")
assert not loader.errors, loader.errors
print("\n".join(ids(suite)))
"""
        expected = subprocess.check_output([sys.executable, "-c", source],
                                           cwd=router, text=True).splitlines()
        self.assertCountEqual(combined, expected)
