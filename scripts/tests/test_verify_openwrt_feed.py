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
        self.coreutils = self.folder / "coreutils-9.12-r1.apk"
        self.stat = self.folder / "coreutils-stat-9.12-r1.apk"
        self.coreutils.write_text("fixture coreutils")
        self.stat.write_text("fixture stat")
        self.commands = []
        self.inspections = []

    def run_command(self, args, *, check):
        self.assertTrue(check)
        self.commands.append(list(args))
        if "verify" in args and any(str(p) in args for p in (self.feed, self.coreutils, self.stat)):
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

    def invoke(self, *options, run=None, agent_arch="aarch64_cortex-a53", luci_arch="noarch", version="2.0.0_beta99-r1", supplement_arch="aarch64_cortex-a53", stat_version="9.12-r1", versions=None):
        args = ["verify-openwrt-feed.py", "--apk-bin", str(self.binary),
                "--feed", str(self.feed), "--firmware-key", str(self.key),
                *options, str(self.agent), str(self.luci)]
        def metadata(binary, package):
            if package in (self.coreutils, self.stat):
                return {"name": package.name.removesuffix("-9.12-r1.apk"),
                        "version": stat_version if package == self.stat else "9.12-r1",
                        "arch": supplement_arch}
            return {"name": package.name.removesuffix("-1.1.0-r1.apk"),
                    "version": versions[package] if versions else version, "arch": agent_arch if package == self.agent else luci_arch}
        output = io.StringIO()
        with patch.object(sys, "argv", args), patch.object(verifier, "metadata", metadata), \
             patch.object(verifier, "inspect_native_package", side_effect=lambda *a: self.inspections.append(a)), \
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
        self.assertEqual(len(self.inspections), 1)
        self.assertEqual(self.inspections[0][2], self.agent)

    def test_legacy_rollback_requires_explicit_mode(self):
        with self.assertRaises(SystemExit):
            self.invoke(agent_arch="noarch", version="1.1.0_beta4-r1")
        output = self.invoke("--legacy-rollback", agent_arch="noarch", version="1.1.0_beta4-r1")
        self.assertIn("LEGACY ROLLBACK ONLY", output)
        self.assertEqual(self.inspections, [])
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

    def test_default_recipe_revisions_reach_solver_and_successful_mock_install(self):
        output = self.invoke("--legacy-rollback",agent_arch="noarch",versions={self.agent:"1.0.0-r10",self.luci:"1.0.0-r6"})
        simulation = [c for c in self.commands if "--simulate" in c]
        install = [c for c in self.commands if "--scripts=no" in c]
        self.assertEqual(len(simulation), 1)
        self.assertEqual(len(install), 1)
        self.assertEqual(simulation[0][-2:], [str(self.agent),str(self.luci)])
        self.assertEqual(install[0][-2:], [str(self.agent),str(self.luci)])
        self.assertIn("Signed dependency closure installed", output)
        # A real solver rejection must prevent the success path.
        self.commands.clear()
        def reject(args, *, check):
            self.run_command(args, check=check)
            if "--simulate" in args:
                raise subprocess.CalledProcessError(1,args)
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke("--legacy-rollback",agent_arch="noarch",versions={self.agent:"1.0.0-r10",self.luci:"1.0.0-r6"},run=reject)
        self.assertFalse(any("--scripts=no" in c for c in self.commands))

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

    def test_supplement_verified_before_test_key_and_used_only_in_fresh_root(self):
        output = self.invoke("--stat-supplement", str(self.coreutils), str(self.stat),
                             "--test-monitor-key", str(self.test_key), "--installed-root", str(self.base))
        self.assertIn("SUPPLEMENTED FRESH CLOSURE", output)
        self.assertEqual(output.count("Supplemental APK SHA256"), 2)
        verify = [c for c in self.commands if "verify" in c]
        self.assertEqual(verify[1][-2:], [str(self.coreutils), str(self.stat)])
        fresh = [c for c in self.commands if "--root" in c and ("--simulate" in c or "--scripts=no" in c)]
        self.assertEqual(len(fresh), 3)
        self.assertTrue(all(str(self.stat) in c for c in fresh[:2]))
        self.assertNotIn(str(self.stat), fresh[-1])
        self.assertNotIn(str(self.coreutils), fresh[-1])

    def test_wrong_supplement_stops_before_solver(self):
        for options in ({"supplement_arch": "x86_64"}, {"stat_version": "9.13-r1"}):
            with self.subTest(options=options), self.assertRaises(SystemExit):
                self.invoke("--stat-supplement", str(self.coreutils), str(self.stat), **options)
        with self.assertRaises(SystemExit):
            self.invoke("--stat-supplement", str(self.coreutils), str(self.coreutils))
        self.assertFalse(any("--root" in c for c in self.commands))

    def test_supplement_signature_failure_never_uses_monitor_test_key(self):
        def fail(args, *, check):
            self.run_command(args, check=check)
            if str(self.stat) in args:
                raise subprocess.CalledProcessError(1, args)
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke("--stat-supplement", str(self.coreutils), str(self.stat),
                        "--test-monitor-key", str(self.test_key), run=fail)
        self.assertEqual(len(self.commands), 2)

    def test_supplement_is_not_installed_base_only(self):
        with self.assertRaises(SystemExit):
            self.invoke("--stat-supplement", str(self.coreutils), str(self.stat),
                        "--installed-root", str(self.base), "--installed-base-only")
        self.assertEqual(self.commands, [])

    def test_missing_inventory_file_blocks_simulation(self):
        (self.base / "etc/apk/world").unlink()
        with self.assertRaises(SystemExit):
            self.invoke("--installed-root", str(self.base), "--installed-base-only")
        self.assertFalse(any("--simulate" in c for c in self.commands))


class NativeElfTest(unittest.TestCase):
    GOOD = """
  Class: ELF64
  Data: 2's complement, little endian
  Type: DYN (Position-Independent Executable file)
  Machine: AArch64
      [Requesting program interpreter: /lib/ld-musl-aarch64.so.1]
  GNU_STACK 0x000000 0x000000 0x000000 0x000000 0x000000 RW 0x10
  GNU_RELRO 0x000000 0x000000 0x000000 0x000000 0x000000 R 0x1
 0x0000000000000001 (NEEDED) Shared library: [libc.so]
 0x0000000000000018 (BIND_NOW)
 0x000000006ffffffb (FLAGS_1) Flags: NOW PIE
"""

    def test_valid_stripped_native_elf(self):
        self.assertEqual(verifier.validate_elf(self.GOOD, "nicx-daemon"), ["libc.so"])

    def test_unsafe_or_wrong_native_elf(self):
        for old, new in (
            ("ELF64", "ELF32"), ("little endian", "big endian"),
            ("AArch64", "Advanced Micro Devices X86-64"),
            ("Type: DYN", "Type: EXEC"),
            ("ld-musl-aarch64.so.1", "ld-linux-aarch64.so.1"),
            ("GNU_RELRO", "LOAD"), (" RW 0x10", " RWE 0x10"),
            ("GNU_STACK", "LOAD"), ("NOW PIE", "NOW"),
            ("(BIND_NOW)", "(DEBUG)"),
            ("[libc.so]", "[/tmp/libc.so]"),
            ("(NEEDED)", "(DEBUG)"),
        ):
            report = self.GOOD.replace(old, new)
            if old == "(BIND_NOW)":
                report = report.replace("NOW PIE", "PIE")
            with self.subTest(old=old), self.assertRaises(ValueError):
                verifier.validate_elf(report, "nicx-daemon")
        for line in ("(RPATH) Library rpath: [/tmp]", "(RUNPATH) Library runpath: [/tmp]", "(TEXTREL)"):
            with self.subTest(line=line), self.assertRaises(ValueError):
                verifier.validate_elf(self.GOOD + line, "nicx-daemon")

    def test_missing_unsafe_executable_and_directory(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            def extract(args, *, check):
                directory = Path(args[args.index("--destination") + 1]) / "usr/lib/nicx-telemetry"
                directory.mkdir(parents=True)
                for name in verifier.NATIVE_BINARIES:
                    path = directory / name
                    path.write_text("fixture")
                    path.chmod(0o755)
                (directory / "nicx-http").unlink()
                (directory / "nicx-http").symlink_to("/bin/true")
            with patch.object(verifier.subprocess, "run", side_effect=extract), \
                 patch.object(verifier.subprocess, "check_output", return_value=self.GOOD):
                with self.assertRaises(ValueError):
                    verifier.inspect_native_package(folder/"apk", folder/"keys", folder/"agent", folder/"out")
