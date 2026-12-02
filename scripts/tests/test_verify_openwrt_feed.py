"""Exercise verifier control flow without a host APK installation."""
import contextlib
import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "verify_feed", Path(__file__).resolve().parents[1] / "verify-openwrt-feed.py"
)
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)


class VerifyFeedTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.binary = self.folder / "apk"
        self.feed = self.folder / "packages.adb"
        self.key = self.folder / "firmware.pem"
        self.test_key = self.folder / "test.pem"
        self.agent = self.folder / "nicx-telemetry-1.1.0-r1.apk"
        self.luci = self.folder / "luci-app-nicx-telemetry-1.1.0-r1.apk"
        for path in (self.binary, self.feed, self.key, self.test_key, self.agent, self.luci):
            path.write_text("fixture")
        self.base = self.folder / "base"
        for name in ("lib/apk/db/installed", "etc/apk/world"):
            target = self.base / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(name)
        self.commands = []

    def run_command(self, args, *, check):
        self.assertTrue(check)
        self.commands.append(list(args))
        if "verify" in args and str(self.feed) in args:
            keys = Path(args[args.index("--keys-dir") + 1])
            self.assertEqual(sorted(p.name for p in keys.iterdir()), ["firmware.pem"])
        if "--root" in args:
            self.assertIn("--network=no", args)
        if "--root" in args and "--simulate" in args:
            root = Path(args[args.index("--root") + 1])
            if root.name == "installed-base":
                self.assertNotEqual(root, self.base)
                self.assertEqual((root / "etc/apk/world").read_text(), "etc/apk/world")
                self.assertEqual((root / "lib/apk/db/installed").read_text(), "lib/apk/db/installed")

    def invoke(self, *options, run=None, agent_arch="aarch64_cortex-a53", luci_arch="noarch", version="2.0.0_beta99-r1"):
        args = ["verify-openwrt-feed.py", "--apk-bin", str(self.binary),
                "--feed", str(self.feed), "--firmware-key", str(self.key),
                *options, str(self.agent), str(self.luci)]
        def metadata(binary, package):
            return {"name": package.name.removesuffix("-1.1.0-r1.apk"),
                    "version": version, "arch": agent_arch if package == self.agent else luci_arch}
        output = io.StringIO()
        with patch.object(sys, "argv", args), patch.object(verifier, "metadata", metadata), \
             patch.object(verifier.subprocess, "run", side_effect=run or self.run_command), \
             contextlib.redirect_stdout(output), contextlib.redirect_stderr(io.StringIO()):
            verifier.main()
        return output.getvalue()

    def test_default_tests_fresh_closure_and_installed_inventory(self):
        self.invoke("--installed-root", str(self.base), "--test-monitor-key", str(self.test_key))
        self.assertEqual(sum("--simulate" in c for c in self.commands), 2)
        self.assertEqual(sum("--scripts=no" in c for c in self.commands), 1)
        self.assertEqual((self.base / "etc/apk/world").read_text(), "etc/apk/world")

    def test_native_agent_and_noarch_luci(self):
        self.invoke(agent_arch="aarch64_cortex-a53")
        self.assertTrue(any("--scripts=no" in c for c in self.commands))

    def test_legacy_rollback_requires_explicit_mode(self):
        with self.assertRaises(SystemExit):
            self.invoke(agent_arch="noarch", version="1.1.0_beta4-r1")
        output = self.invoke("--legacy-rollback", agent_arch="noarch", version="1.1.0_beta4-r1")
        self.assertIn("LEGACY ROLLBACK ONLY", output)
        with self.assertRaises(SystemExit):
            self.invoke("--legacy-rollback")
        with self.assertRaises(SystemExit):
            self.invoke(agent_arch="noarch")
        with self.assertRaises(SystemExit):
            self.invoke(version="1.1.0-r1")

    def test_wrong_architecture_rejected(self):
        for agent, luci in (("x86_64", "noarch"), ("aarch64_cortex-a53", "aarch64_cortex-a53")):
            with self.subTest(agent=agent, luci=luci), self.assertRaises(SystemExit):
                self.invoke(agent_arch=agent, luci_arch=luci)

    def test_installed_only_does_not_attempt_fresh_install(self):
        output = self.invoke("--installed-root", str(self.base), "--installed-base-only")
        self.assertEqual(sum("--simulate" in c for c in self.commands), 1)
        self.assertFalse(any("--initdb" in c or "--scripts=no" in c for c in self.commands))
        self.assertIn("fresh dependency closure was not tested", output)

    def test_installed_only_requires_inventory(self):
        with self.assertRaises(SystemExit):
            self.invoke("--installed-base-only")
        self.assertEqual(self.commands, [])

    def test_wrong_firmware_key_stops_before_secondary_key_or_package_verification(self):
        def fail(args, *, check):
            self.run_command(args, check=check)
            raise subprocess.CalledProcessError(1, args)
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke("--test-monitor-key", str(self.test_key), run=fail)
        self.assertEqual(len(self.commands), 1)

    def test_missing_inventory_file_blocks_simulation(self):
        (self.base / "etc/apk/world").unlink()
        with self.assertRaises(SystemExit):
            self.invoke("--installed-root", str(self.base), "--installed-base-only")
        self.assertFalse(any("--simulate" in c for c in self.commands))
