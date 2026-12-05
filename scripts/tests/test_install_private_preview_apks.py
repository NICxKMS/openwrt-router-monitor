"""Post-sysupgrade installer contract, no SSH or live package actions."""
import importlib.util
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
spec = importlib.util.spec_from_file_location("preview_installer", ROOT / "scripts/install-private-preview-apks.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)

VERSION = "2.0.0_alpha2-r1"
PACKAGES = {f"{name}-{VERSION}.apk": {"name":name,"version":VERSION,"arch":arch}
            for name,arch in (("nicx-telemetry","aarch64_cortex-a53"),("luci-app-nicx-telemetry","noarch"))}
PLAN = "\n".join(f"({i}/2) Installing {p['name']} ({p['version']})" for i,p in enumerate(PACKAGES.values(),1))


class PrivatePreviewInstallTest(unittest.TestCase):
    def test_exact_plan(self):
        installer.check_plan(PLAN, PACKAGES)
        for plan in (PLAN+"\n(3/3) Installing unrelated (1-r1)",
                     PLAN.replace("Installing","Purging",1),
                     PLAN.replace(VERSION,"2.0.0_alpha1-r1",1),
                     PLAN.splitlines()[0], PLAN+"\n"+PLAN.splitlines()[0]):
            with self.subTest(plan=plan), self.assertRaises(ValueError):
                installer.check_plan(plan, PACKAGES)


    def test_reviewed_lifecycle_templates(self):
        from apk_identity import check_maintainer_scripts
        # Captured verbatim from apk.static adbdump of the actual SDK-built
        # Alpha 2 package pair, not generated from the verifier's templates.
        fixtures = Path(__file__).parent / "fixtures/apk-lifecycle"
        for package in ("nicx-telemetry", "luci-app-nicx-telemetry"):
            report = (fixtures / (package + ".txt")).read_text()
            check_maintainer_scripts(report, package)
            changes = [
                report.replace("    default_postinst\n", "    # changed\n", 1),
                report + "  unexpected: |\n    # extra hook\n",
                report + "triggers: # 1 items\n  - /tmp\n",
                report + report, "",
            ]
            if package == "luci-app-nicx-telemetry":
                changes.append(report.replace("/etc/init.d/rpcd reload", "/etc/init.d/rpcd restart", 1))
            for changed in changes:
                with self.subTest(package=package, changed=changed), self.assertRaises(ValueError):
                    check_maintainer_scripts(changed, package)

    def test_capacity_report_requires_both_mounts_and_reserves(self):
        report="Filesystem 1024-blocks Used Available Capacity Mounted on\n"
        good=report+"tmpfs 244012 11912 232100 5% /tmp\n/dev/ubi0_2 183724 19764 159124 11% /overlay\n"
        installer.check_space(good,1024*1024)
        for value in (good.replace("232100","1024"),good.replace("159124","1024"),
                      good.replace("/overlay","/"),good+good.splitlines()[1]+"\n"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                installer.check_space(value,1024*1024)

    def test_signed_snapshot_metadata_and_checksums(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            source=root/"source"; source.mkdir()
            destination=root/"snapshot"; destination.mkdir()
            (source/"SOURCE_COMMIT").write_text("a"*40+"\n")
            (source/"SIGNING_KEY_SHA256").write_text("b"*64+"\n")
            for name in PACKAGES:
                (source/name).write_bytes(name.encode())
            checksums="".join(f"{hashlib.sha256(name.encode()).hexdigest()}  ./{name}\n" for name in PACKAGES)
            (source/"SHA256SUMS").write_text(checksums)
            with patch.object(installer,"official_inputs",return_value=(root/"apk",root/"key","b"*64)), \
                    patch.object(installer,"verify_apk_pair") as verify:
                self.assertEqual(installer.snapshot_pair(source,destination,"v2.0.0-alpha.2","a"*40,root/"apk")[0],PACKAGES)
                verify.assert_called_once_with(destination,PACKAGES,root/"apk",root/"key","b"*64,"a"*40)
                verify.reset_mock()
                (source/"SIGNING_KEY_SHA256").write_text("c"*64+"\n")
                with self.assertRaisesRegex(ValueError,"signing identity"):
                    installer.snapshot_pair(source,destination,"v2.0.0-alpha.2","a"*40,root/"apk")
                verify.assert_not_called()
                (source/"SIGNING_KEY_SHA256").write_text("b"*64+"\n")
                (source/next(iter(PACKAGES))).write_bytes(b"changed")
                with self.assertRaisesRegex(ValueError,"checksum mismatch"):
                    installer.snapshot_pair(source,destination,"v2.0.0-alpha.2","a"*40,root/"apk")
                verify.assert_not_called()

    def test_shell_templates_parse_and_do_not_reconfigure_services(self):
        for script in (installer.PREFLIGHT,installer.BACKUP,installer.APPLY):
            subprocess.run(["sh","-n"],input=script,text=True,check=True)
        self.assertIn("autorate_stats_enabled=0",installer.APPLY)
        self.assertIn("adguard_details_enabled=0",installer.APPLY)
        self.assertIn("nicx-telemetry.main.enabled=0",installer.APPLY)
        self.assertNotIn("/etc/init.d/cake-autorate",installer.APPLY)
        self.assertNotIn("/etc/init.d/adguardhome",installer.APPLY)
        self.assertNotIn("--allow-untrusted",installer.APPLY)
