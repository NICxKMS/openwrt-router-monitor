"""UI02 independent negative-only same-router Alpha2 -> 2.1 pre-install gates.

No network, router, package installation, signing, reboot, credentials, or hosted
access. This test deliberately supplies a simulated already-installed pair.
"""
import hashlib
import importlib.util
from pathlib import Path
import subprocess
import sys
import types
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from release_version import ReleaseVersion
from release_trust import (FIRMWARE_DER_SHA256, FIRMWARE_PEM_SHA256,
                           PUBLIC_KEY, APK_BINARY_SHA256)

spec = importlib.util.spec_from_file_location("ui02_installer_gate", ROOT / "scripts/install-private-preview-apks.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class PreinstallNegativeOnly(unittest.TestCase):
    def test_21_alpha1_is_rehearsal_only_and_fails_before_any_external_operation(self):
        candidate = ReleaseVersion.parse("v2.1.0-alpha.1")
        self.assertEqual(candidate.apk_version, "2.1.0_alpha1-r1")
        candidate.require_local_private_update_candidate()
        for gate in (candidate.require_private_alpha_update,
                     candidate.require_local_alpha_release,
                     candidate.require_official_release):
            with self.subTest(gate=gate.__name__), self.assertRaises(ValueError):
                gate()
        self.assertFalse(candidate.compatible_with_apk("2.0.0_alpha2-r1"))
        for apply in (False, True):
            with self.subTest(apply=apply):
                args = types.SimpleNamespace(
                    release_tag="v2.1.0-alpha.1", ci_run="synthetic-only",
                    router="root@192.0.2.1", packages=Path("/nonexistent"),
                    apk_bin=Path("/nonexistent"), apply=apply)
                # The installer imports its local gate module before version
                # rejection, but cannot execute Git, CI, SSH or package staging.
                fake_gate = types.SimpleNamespace(qualify=Mock(
                    side_effect=AssertionError("must not run qualification")))
                with patch.object(installer, "load", return_value=fake_gate) as local_import, \
                     patch.object(installer.subprocess, "check_output", side_effect=AssertionError("must not inspect git")), \
                     patch.object(installer, "snapshot_pair", side_effect=AssertionError("must not access packages")):
                    with self.assertRaisesRegex(ValueError, "V2.0 Alpha 2 or later"):
                        installer.install(args)
                local_import.assert_called_once_with("integration_gate", "check-alpha-integration.py")
                fake_gate.qualify.assert_not_called()
        with patch.object(installer, "official_inputs", side_effect=AssertionError("no trust or package access")):
            with self.assertRaisesRegex(ValueError, "V2.0 Alpha 2 or later"):
                installer.snapshot_pair(Path("/nonexistent"), Path("/nonexistent"),
                                        "v2.1.0-alpha.1", "a" * 40,
                                        Path("/nonexistent"))

    def test_absent_pair_installer_rejects_installed_alpha2_before_stage_or_mutation(self):
        verified_version = "2.0.0_alpha2-r1"
        for apply in (False, True):
          for members in (("nicx-telemetry", "luci-app-nicx-telemetry"),
                          ("nicx-telemetry",),
                          ("luci-app-nicx-telemetry",)):
            with self.subTest(members=members, apply=apply):
                args = types.SimpleNamespace(
                    release_tag="v2.0.0-alpha.2", ci_run="synthetic-only",
                    router="root@192.0.2.1", packages=Path("/nonexistent"),
                    apk_bin=Path("/nonexistent"), apply=apply)
                installed = {"kernel": {"version": "6.18.65-r1"}}
                installed.update({name: {"version": verified_version} for name in members})
                calls = []
                fake_remote = Mock(side_effect=lambda _ssh, command, **_kw:
                                   calls.append(command) or types.SimpleNamespace(
                                       stdout="jiorouter,ax6000-jidu6111\n"))
                fake_installer = types.SimpleNamespace(
                    BOARD="jiorouter,ax6000-jidu6111", APK=Path("/no-apk"),
                    remote=fake_remote, packages=Mock(return_value=installed),
                    router_identity=Mock(side_effect=AssertionError("must not inspect feed")),
                    select_feed=Mock(side_effect=AssertionError("must not select feed")))
                fake_gate = types.SimpleNamespace(qualify=Mock(return_value=None))
                def loader(name, _filename):
                    return fake_gate if name == "integration_gate" else fake_installer
                with patch.object(installer, "load", side_effect=loader), \
                     patch.object(installer.subprocess, "check_output", return_value="a" * 40 + "\n"), \
                     patch.object(installer, "snapshot_pair", side_effect=AssertionError("must not stage APKs")):
                    with self.assertRaisesRegex(ValueError, "both monitor packages absent"):
                        installer.install(args)
                fake_gate.qualify.assert_called_once()
                fake_installer.packages.assert_called_once()
                fake_installer.router_identity.assert_not_called()
                fake_installer.select_feed.assert_not_called()
                self.assertEqual(calls, [["cat", "/tmp/sysinfo/board_name"]])

    def test_transaction_plan_fails_closed_on_upgrade_or_other_package_actions(self):
        version = "2.0.0_alpha2-r1"
        packages = {
            f"nicx-telemetry-{version}.apk": {"name": "nicx-telemetry", "version": version},
            f"luci-app-nicx-telemetry-{version}.apk": {"name": "luci-app-nicx-telemetry", "version": version}
        }
        normal = "\n".join(f"({n}/2) Installing {p['name']} ({version})"
                           for n,p in enumerate(packages.values(), 1))
        for change in ("Upgrading", "Reinstalling", "Downgrading", "Removing",
                       "Purging", "Replacing", "Installing"):
            with self.subTest(action=change):
                candidate = (normal.replace("Installing", change, 1) if change != "Installing"
                             else normal + "\n(3/3) Installing unauthorized-addon (1.0-r1)")
                with self.assertRaises(ValueError):
                    installer.check_plan(candidate, packages)

    def test_firmware_trust_is_pinned_and_test_signer_not_rollback_trust(self):
        self.assertEqual(hashlib.sha256(PUBLIC_KEY.read_bytes()).hexdigest(), FIRMWARE_PEM_SHA256)
        self.assertEqual(FIRMWARE_DER_SHA256,
                         "e12a38bf0b1c1b3238e7e1d5798b5765c88ab10e0c153c428ad2aadb0094d28b")
        der = subprocess.check_output(
            ["openssl", "pkey", "-pubin", "-in", str(PUBLIC_KEY), "-outform", "DER"],
            stderr=subprocess.DEVNULL, timeout=15)
        self.assertEqual(hashlib.sha256(der).hexdigest(), FIRMWARE_DER_SHA256)
        self.assertEqual(len(APK_BINARY_SHA256), 64)
        # Offline archived package signature proof is external team evidence,
        # not a repository CI fixture; it is attested separately in the review.
        self.assertNotEqual(FIRMWARE_DER_SHA256,
                            "bdf2da23b816a12f93c1e3b203641733afbf2e6fcc6bee31827621a0f75a81dc")

    def test_installer_templates_have_no_untrusted_rekey_or_router_restart_path(self):
        for name in ("PREFLIGHT", "BACKUP", "APPLY"):
            shell = getattr(installer, name)
            subprocess.run(["sh", "-n"], input=shell, text=True, check=True, timeout=5)
            for prohibited in ("--allow-untrusted", "--keys-dir", "sysupgrade", "reboot", "apk keys",
                               "uci set nicx-telemetry.main.endpoint="):
                with self.subTest(name=name, prohibited=prohibited):
                    self.assertNotIn(prohibited, shell)
        self.assertIn("nicx-telemetry.main.enabled=0", installer.APPLY)
        self.assertIn("apk --network=no --no-cache --repositories-file /dev/null add", installer.APPLY)
        self.assertIn("test \"$(uci -q get nicx-telemetry.main.endpoint)\" = https://beta.router.nicx.me",
                      installer.PREFLIGHT)


if __name__ == "__main__":
    unittest.main()
