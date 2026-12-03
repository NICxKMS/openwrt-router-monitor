"""Local integration CI contract checks."""
import json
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

    def test_pinned_dashboard_oracles_have_explicit_commands(self):
        scripts = json.loads((ROOT / "package.json").read_text())["scripts"]
        runner = "node tests/browser/historical-dashboard-fixtures.mjs"
        self.assertEqual(scripts["test:historical:dashboard"], runner + " --unit")
        self.assertEqual(scripts["test:historical:browser"], runner + " --browser")
        steps = self.ci["jobs"]["verify"]["steps"]
        commands = [step.get("run", "") for step in steps]
        for command in ("pnpm test:historical:dashboard", "pnpm test:historical:browser", "pnpm test:browser"):
            self.assertEqual(commands.count(command), 1)
            step = steps[commands.index(command)]
            self.assertNotIn("continue-on-error", step)
            self.assertNotIn("if", step)
            if command.startswith("pnpm test:historical:"):
                self.assertEqual(step.get("env"), {"NICX_HISTORICAL_DEPS_ONLINE": "1"})
        install = commands.index("pnpm install --frozen-lockfile")
        chromium = next(i for i, command in enumerate(commands) if "playwright install" in command)
        self.assertLess(install, commands.index("pnpm test:historical:dashboard"))
        self.assertLess(chromium, commands.index("pnpm test:browser"))
        self.assertLess(chromium, commands.index("pnpm test:historical:browser"))
        self.assertNotIn("pnpm test:browser:v2", commands)
        build = next(command for command in commands if "exec vite build" in command)
        self.assertEqual(build.count("exec vite build"), 1)
        self.assertEqual(build.count("pnpm --filter @nicx/worker build"), 1)
        self.assertNotIn("VITE_EXPERIMENTAL_V2", build)
        self.assertEqual(commands.count("pnpm test:router"), 1)
        self.assertEqual(commands.count("pnpm test:native"), 1)
        self.assertEqual(commands.count("pnpm test:historical:database"), 1)
        self.assertEqual(commands.count("pnpm test:historical:worker"), 1)
        checkout = next(step for step in steps if step.get("uses", "").startswith("actions/checkout@"))
        self.assertEqual(checkout["with"]["fetch-depth"], "0")
        self.assertEqual(checkout["with"]["persist-credentials"], "false")
