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
        self.assertEqual(scripts["test:historical:dashboard:all"], runner + " --all")
        inventory = {
            "application": ["python3 -B -m unittest discover -s scripts/tests -v",
                            "node --test scripts/tests/cloud-smoke.test.mjs",
                            "pnpm preflight", "python3 -B scripts/preview-config.py --check",
                            "pnpm test --maxWorkers=4", "pnpm typecheck"],
            "historical-database": ["pnpm test:historical:worker", "pnpm test:database",
                                    "pnpm test:historical:database"],
            "router": ['python3 tests/router/run_shard.py ${{ matrix.shard }} --workers "$NICX_TEST_WORKERS"'],
            "native": ["pnpm test:native --shard ${{ matrix.shard }}"],
            "browser": ['pnpm test:browser --project=${{ matrix.project }} --workers="$NICX_TEST_WORKERS" --fully-parallel'],
            "historical-dashboard": ['pnpm run "$HISTORICAL_SCRIPT" "--project=$HISTORICAL_PROJECT"'],
        }
        all_commands = [step.get("run", "") for name, job in jobs.items()
                        if name != "verify" for step in job["steps"]]
        for name, expected in inventory.items():
            steps = jobs[name]["steps"]
            commands = [step.get("run", "") for step in steps]
            for command in expected:
                self.assertEqual(commands.count(command), 1, name)
                self.assertEqual(all_commands.count(command), 1, name)
                setup = next(i for i, step in enumerate(steps) if step.get("uses") == "./.github/actions/setup-project")
                self.assertLess(setup, commands.index(command))
                if name == "historical-dashboard":
                    self.assertEqual(steps[commands.index(command)]["env"], {
                        "NICX_HISTORICAL_DEPS_ONLINE": "1",
                        "HISTORICAL_SCRIPT": "${{ matrix.script }}",
                        "HISTORICAL_PROJECT": "${{ matrix.project }}",
                    })
        self.assertNotIn("pnpm test:browser:v2", all_commands)
        self.assertNotIn("pnpm test:browser", all_commands)
        self.assertEqual(jobs["router"]["strategy"], {"fail-fast": "false", "matrix": {"shard": ["management", "v2-lifecycle", "v2-remaining"]}})
        self.assertNotIn("pnpm test:router", all_commands)
        self.assertEqual(jobs["native"]["strategy"], {"fail-fast": "false", "matrix": {"shard": ["core", "runtime"]}})
        self.assertEqual(jobs["historical-dashboard"]["strategy"], {
            "fail-fast": "false", "matrix": {"include": [
                {"project": "desktop", "script": "test:historical:dashboard:all"},
                {"project": "mobile", "script": "test:historical:browser"},
            ]},
        })
        browser = jobs["browser"]
        self.assertEqual(browser["strategy"], {"fail-fast": "false", "matrix": {"project": ["desktop", "mobile"]}})
        for name in ("browser", "historical-dashboard", "luci-browser"):
            commands = [step.get("run", "") for step in jobs[name]["steps"]]
            chromium = commands.index("bash scripts/install-ci-browser.sh")
            if name == "luci-browser":
                script = next(step["run"] for step in jobs[name]["steps"]
                              if step.get("name") == "Run independent LuCI browser fixtures concurrently")
                self.assertLess(chromium, commands.index(script))
                for path in ("tests/router/luci-browser.cjs", "tests/browser/luci-native-health.cjs",
                             "tests/browser/luci-presets.cjs"):
                    self.assertEqual(script.count("node " + path + " &"), 1)
                self.assertIn('wait "$pid" || failed=1', script)
                self.assertIn('exit "$failed"', script)
            else:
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
        races = next(i for i, step in enumerate(postgres) if "bash tests/database/run-native.sh" in step.get("run", ""))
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
            self.assertEqual(checkout["with"]["fetch-depth"], "1" if name == "postgres" else "0")
            self.assertEqual(checkout["with"]["persist-credentials"], "false")


    def test_shared_toolchain_and_postgres_inventory(self):
        action = yaml.load((ROOT / ".github/actions/setup-project/action.yml").read_text(), Loader=yaml.BaseLoader)
        self.assertEqual(action["runs"]["using"], "composite")
        steps = action["runs"]["steps"]
        self.assertRegex(steps[0]["uses"], r"^pnpm/action-setup@[a-f0-9]{40}$")
        self.assertRegex(steps[1]["uses"], r"^actions/setup-node@[a-f0-9]{40}$")
        self.assertEqual(steps[1]["with"], {"node-version": "24.23.0", "cache": "pnpm", "cache-dependency-path": "pnpm-lock.yaml"})
        self.assertIn("sys.version_info[:2] == (3, 14)", steps[2]["run"])
        self.assertEqual(steps[3]["run"], "pnpm install --frozen-lockfile --prefer-offline")
        for step in steps:
            self.assertNotIn("if", step)
            self.assertNotIn("continue-on-error", step)
        for job in self.release["jobs"].values():
            self.assertEqual(sum(step.get("uses") == "./.github/actions/setup-project" for step in job["steps"]), 1)
        postgres = self.ci["jobs"]["postgres"]["steps"]
        self.assertFalse(any("pnpm" in step.get("run", "") or
                             "setup-project" in step.get("uses", "") for step in postgres))
        scripts = json.loads((ROOT / "package.json").read_text())["scripts"]
        self.assertEqual(scripts["test:v2:postgres"], "bash tests/database/run-native.sh")
        program = (ROOT / "tests/database/run-native.sh").read_text()
        self.assertIn("set -euo pipefail", program)
        files = ["v2-postgres-races", "v2-notification-native", "v2-lifecycle-native",
                 "v2-history-erase-native", "v2-history-cache-native", "v2-daily-usage-native",
                 "v2-owner-labels-native", "v2-overview-native", "v2-release-readiness-native"]
        self.assertEqual([line.strip() for line in program.splitlines() if line.strip().startswith("tests/database/")],
                         [f"tests/database/{name}.py" for name in files])
        self.assertIn('xargs -0 -n 1 -P "$workers" python3', program)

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


    def test_native_shard_contract(self):
        program = (ROOT / "tests/native/run.sh").read_text()
        self.assertIn("shard=all", program)
        self.assertIn('case "$shard" in core|runtime)', program)
        self.assertIn('if [[ $shard != runtime ]]; then', program)
        self.assertIn('if [[ $shard != core ]]; then', program)
        self.assertIn('if [[ ${1:-} == --target ]]; then', program)
        # Invalid combinations are rejected before any fixture build.
        for args in (["--shard", "bad"], ["--target", "--shard", "core"], ["--shard"]):
            result = subprocess.run(["bash", str(ROOT / "tests/native/run.sh"), *args],
                                    capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 2)


    def test_apt_cache_is_ci_only_and_precedes_installation(self):
        action = yaml.load((ROOT / ".github/actions/setup-apt-cache/action.yml").read_text(),
                           Loader=yaml.BaseLoader)
        steps = action["runs"]["steps"]
        cache = next(step for step in steps if step.get("uses", "").startswith("actions/cache@"))
        self.assertRegex(cache["uses"], r"^actions/cache@[a-f0-9]{40}$")
        self.assertEqual(cache["with"]["path"], "${{ runner.temp }}/nicx-apt-debs")
        self.assertIn("${{ runner.arch }}", cache["with"]["key"])
        self.assertIn("${{ inputs.family }}", cache["with"]["key"])
        self.assertIn("${{ steps.week.outputs.week }}", cache["with"]["key"])
        for name in ("native", "browser", "historical-dashboard", "luci-browser"):
            job = self.ci["jobs"][name]["steps"]
            restore = next(i for i, step in enumerate(job) if step.get("uses") == "./.github/actions/setup-apt-cache")
            install = next(i for i, step in enumerate(job) if step.get("name") in (
                "Prepare router test tools", "Prepare pinned Chromium and system dependencies"))
            collect = next(i for i, step in enumerate(job) if step.get("name") == "Collect authenticated APT archives")
            self.assertLess(restore, install)
            self.assertLess(install, collect)
        for job in self.release["jobs"].values():
            self.assertFalse(any("setup-apt-cache" in step.get("uses", "") for step in job["steps"]))


    def test_historical_browser_project_is_not_shadowed_by_lock_document(self):
        source = (ROOT / "tests/browser/historical-dashboard-fixtures.mjs").read_text()
        self.assertIn("const browserProject=process.argv[3];", source)
        self.assertIn("sha(projectLock)", source)
        self.assertIn("...(browserProject?[browserProject]:[])", source)
        self.assertEqual(source.count("const browserProject="), 1)


    def test_four_core_resource_budget(self):
        self.assertEqual(self.ci["env"]["NICX_TEST_WORKERS"], "4")
        self.assertIn("pnpm test --maxWorkers=4",
                      " ".join(step.get("run", "") for step in self.release["jobs"]["verify"]["steps"]))
        jshn = (ROOT / "scripts/build-test-jshn.sh").read_text()
        self.assertIn('--parallel "$workers"', jshn)
        scripts = json.loads((ROOT / "package.json").read_text())["scripts"]
        self.assertIn("--test-concurrency=4", scripts["test:database"])
        self.assertIn("--test-concurrency=4", scripts["test:historical:database"])

    def test_router_worker_partition_is_complete(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("router_shards", ROOT / "tests/router/run_shard.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        for size in (1, 2, 3, 4, 5, 351):
            identities = [f"test_{i}" for i in range(size)]
            for workers in range(1, 5):
                groups = module.split_cases(identities, workers)
                self.assertEqual(len(groups), min(size, workers))
                self.assertTrue(all(groups))
                self.assertCountEqual([test for group in groups for test in group], identities)
