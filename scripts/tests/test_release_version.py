from pathlib import Path
import subprocess
import sys
import unittest

from scripts.release_version import ReleaseVersion


class ReleaseVersionTests(unittest.TestCase):
    def test_stable_and_beta_share_a_compatibility_series(self):
        stable = ReleaseVersion.parse("v1.12.3")
        beta = ReleaseVersion.parse("v1.12.3-beta.24")
        self.assertEqual(stable.series, "1.12")
        self.assertEqual(beta.series, stable.series)
        self.assertEqual(stable.channel, "stable")
        self.assertEqual(beta.channel, "beta")
        self.assertEqual(stable.apk_version, "1.12.3-r1")
        self.assertEqual(beta.apk_version, "1.12.3_beta24-r1")

    def test_native_package_identity_and_buildroot_defaults(self):
        root = Path(__file__).resolve().parents[2]
        for tag in ("v1.1.2", "v1.1.2-beta.4", "v3.0.0-beta.1"):
            with self.subTest(tag=tag), self.assertRaisesRegex(ValueError, "require a V2"):
                ReleaseVersion.parse(tag).require_native_package_release()
        for tag in ("v2.0.0-beta.1", "v2.1.3"):
            ReleaseVersion.parse(tag).require_native_package_release()
        for name in ("nicx-telemetry", "luci-app-nicx-telemetry"):
            recipe = (root / "openwrt" / name / "Makefile").read_text()
            self.assertIn("PKG_VERSION:=$(or $(NICX_MONITOR_RELEASE_VERSION),2.0.0_alpha0)", recipe)
            self.assertEqual([line for line in recipe.splitlines() if line.startswith("PKG_RELEASE:=")], ["PKG_RELEASE:=1"])
        helper = root / "scripts/build-monitor-apks.sh"
        check = subprocess.run(["sh", str(helper), "/missing-sdk-for-test", "v1.1.2", "/unused-output", "/unused-private", "/unused-public"],
                               capture_output=True, text=True, check=False)
        self.assertNotEqual(check.returncode, 0)
        self.assertIn("Native V2 packages require a V2 release tag", check.stderr)
        self.assertNotIn("missing-sdk-for-test", check.stderr)

    def test_package_build_never_defaults_to_an_sdk_signing_key(self):
        root = Path(__file__).resolve().parents[2]
        helper = root / "scripts/build-monitor-apks.sh"
        check = subprocess.run(["sh", str(helper), "/missing-sdk-for-test",
                                "v2.0.0-beta.1", "/unused-output"],
                               capture_output=True, text=True, check=False)
        self.assertEqual(check.returncode, 2)
        self.assertIn("SIGNING_PRIVATE_KEY SIGNING_PUBLIC_KEY", check.stderr)
        self.assertNotIn("missing-sdk-for-test", check.stderr)
        script = helper.read_text()
        import shutil
        import tempfile
        self.assertNotRegex(script, r'\$\{?sdk\}?/(?:private|public)-key\.pem')
        with tempfile.TemporaryDirectory() as directory:
            # Exercise the real helper in its own clean committed source tree.
            # CI tooling may create untracked files in the parent checkout.
            fixture=Path(directory)/'source';scripts=fixture/'scripts';scripts.mkdir(parents=True)
            shutil.copyfile(helper,scripts/helper.name)
            shutil.copyfile(root/'scripts/release_version.py',scripts/'release_version.py')
            subprocess.run(['git','init','-q',str(fixture)],check=True,capture_output=True)
            subprocess.run(['git','-C',str(fixture),'add','scripts'],check=True,capture_output=True)
            subprocess.run(['git','-C',str(fixture),'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture'],check=True,capture_output=True)
            sdk=Path(directory)/'sdk';sdk.mkdir()
            (sdk/'private-key.pem').write_text('not a real key')
            (sdk/'public-key.pem').write_text('not a real key')
            (sdk/'.config').touch()
            (sdk/'staging_dir/host/bin').mkdir(parents=True)
            tool=sdk/'staging_dir/host/bin/apk';tool.write_text('#!/bin/sh\nexit 99\n');tool.chmod(0o700)
            out=Path(directory)/'out'
            check=subprocess.run(['sh',str(scripts/helper.name),str(sdk),'v2.0.0-beta.1',str(out),str(sdk/'missing-private'),str(sdk/'missing-public')],capture_output=True,text=True)
            self.assertNotEqual(check.returncode,0)
            self.assertFalse(out.exists())
            self.assertIn('SDK, config and signing key pair must be prepared first.',check.stderr)

    def test_publication_policy_allows_only_initial_v2_beta(self):
        root = Path(__file__).resolve().parents[2]
        for tag in ("v1.1.5", "v1.1.5-beta.2", "v2.0.0", "v2.0.0-beta.2", "v2.1.0-beta.1", "v3.0.0"):
            with self.subTest(tag=tag):
                release = ReleaseVersion.parse(tag)
                with self.assertRaisesRegex(ValueError, "Official release blocked"):
                    release.require_official_release()
                check = subprocess.run(
                    [sys.executable, "-B", str(root / "scripts/release_version.py"),
                     "--official-release", tag], capture_output=True, text=True, check=False)
                self.assertNotEqual(check.returncode, 0)
                self.assertIn("Official release blocked", check.stderr)
                self.assertEqual(check.stdout, "")
                # The package-only version CLI is intentionally unaffected.
                local = subprocess.check_output(
                    [sys.executable, "-B", str(root / "scripts/release_version.py"), tag], text=True)
                self.assertEqual(local.strip(), release.apk_version)

        initial = ReleaseVersion.parse("v2.0.0-beta.1")
        initial.require_official_release()
        self.assertEqual(subprocess.check_output(
            [sys.executable,"-B",str(root/"scripts/release_version.py"),
             "--official-release","v2.0.0-beta.1"],text=True).strip(),"2.0.0_beta1-r1")

    def test_official_entrypoints_fail_before_external_work(self):
        root = Path(__file__).resolve().parents[2]
        # Inspect the actual entrypoint order; do not invoke it with real keys,
        # GitHub credentials or a configured SDK.
        prepare = (root / "scripts/prepare-monitor-release.sh").read_text()
        guard = 'python3 -B scripts/release_version.py --official-release "$tag"'
        self.assertEqual(prepare.count(guard), 1)
        for command in ("git fetch", "gh repo view", "sh scripts/build-monitor-apks.sh",
                        "gh release create"):
            self.assertLess(prepare.index(guard), prepare.index(command))
        workflow = (root / ".github/workflows/monitor-release.yml").read_text()
        gate = 'python3 -B scripts/release_version.py --official-release "$RELEASE_TAG"'
        self.assertEqual(workflow.count(gate), 1)
        self.assertLess(workflow.index(gate), workflow.index("gh api"))
        self.assertLess(workflow.index(gate), workflow.index("gh release download"))
        self.assertIn("needs: verify", workflow)
        self.assertLess(prepare.index("Exact main commit must pass"),prepare.index("release_source.py"))
        self.assertLess(prepare.index("release_source.py"),prepare.index("release_trust.py --check-public-key"))
        self.assertLess(prepare.index("release_trust.py --check-public-key"),prepare.index("sh scripts/build-monitor-apks.sh"))
        self.assertLess(prepare.index("release-deploy.py --prepared"),prepare.index("gh release create"))

    def test_rejects_noncanonical_versions(self):
        for tag in ("1.2.3", "v01.2.3", "v1.2.3-beta.0", "v1.2.3-beta.01",
                    "v1.2.3-rc.1", "v1.2.3+r1", "v1.2.3\n"):
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                ReleaseVersion.parse(tag)

    def test_patch_versions_are_independent_in_both_directions(self):
        web = ReleaseVersion.parse("v1.1.4")
        for apk in ("1.1.0-r1", "1.1.2-r7", "1.1.4-r1", "1.1.8-r1", "1.1.0_beta4-r1"):
            with self.subTest(apk=apk):
                self.assertTrue(web.compatible_with_apk(apk))
        preview = ReleaseVersion.parse("v1.1.9-beta.2")
        self.assertTrue(preview.compatible_with_apk("1.1.3-r1"))
        self.assertTrue(preview.compatible_with_apk("1.1.12_beta8-r2"))

    def test_rejects_other_compatibility_series_or_invalid_inventory(self):
        web = ReleaseVersion.parse("v1.1.4")
        for apk in ("1.0.9-r1", "1.2.0-r1", "2.1.4-r1", "1.10.4-r1", "unknown", "", "1.1.4_beta0-r1", None):
            with self.subTest(apk=apk):
                self.assertFalse(web.compatible_with_apk(apk))

    def test_v2_stage_and_environment_are_distinct(self):
        for tag, channel, env, deploy, apk in (
            ("v2.0.0-alpha.1", "alpha", "beta", "beta", "2.0.0_alpha1-r1"),
            ("v2.0.0-beta.1", "beta", "beta", "beta", "2.0.0_beta1-r1"),
            ("v2.0.0", "stable", "production", "stable", "2.0.0-r1"),
        ):
            with self.subTest(tag=tag):
                version = ReleaseVersion.parse(tag)
                version.require_native_package_release()
                self.assertEqual((version.channel, version.environment, version.deployment_channel,
                                  version.apk_version), (channel, env, deploy, apk))
                self.assertEqual(version.compatible_with_apk("2.0.0_alpha0-r1"), env == "beta")
                self.assertEqual(version.compatible_with_apk("2.0.1_beta2-r1"), env == "beta")
                self.assertEqual(version.compatible_with_apk("2.0.0-r1"), env == "production")
                self.assertFalse(version.compatible_with_apk("2.0.0_beta1-r2"))
                self.assertFalse(version.compatible_with_apk("2.0.0_beta1000000000-r1"))
                if channel != "beta":
                    with self.assertRaisesRegex(ValueError, "Official release blocked"):
                        version.require_official_release()
        for tag in ("v2.0.0-alpha.0", "v2.0.0-alpha.01", "v2.0.0-ALPHA.1", "v2.0.1000000000", "v2.0.0-beta.1000000000"):
            with self.assertRaises(ValueError):
                ReleaseVersion.parse(tag)

    def test_private_update_candidate_identity_never_grants_live_compatibility(self):
        for tag in ("v2.0.0-alpha.2", "v2.0.0-alpha.3", "v2.1.0-alpha.1"):
            ReleaseVersion.parse(tag).require_local_private_update_candidate()
        for tag in ("v2.0.0-alpha.1", "v2.1.0-alpha.2", "v2.1.1-alpha.1",
                    "v2.2.0-alpha.1", "v2.1.0-beta.1", "v2.1.0", "v3.0.0-alpha.1"):
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                ReleaseVersion.parse(tag).require_local_private_update_candidate()
        version = ReleaseVersion.parse("v2.1.0-alpha.1")
        self.assertEqual(version.apk_version, "2.1.0_alpha1-r1")
        self.assertEqual(version.environment, "beta")
        for gate in (version.require_local_alpha_release,
                     version.require_private_alpha_update, version.require_official_release):
            with self.assertRaises(ValueError):
                gate()
        for installed in ("2.0.0_alpha2-r1", "2.0.0_beta1-r1", "2.1.0-r1"):
            self.assertFalse(version.compatible_with_apk(installed))

    def test_recipe_pair_is_bound_to_the_same_version(self):
        root = Path(__file__).resolve().parents[2]
        native = (root / "openwrt/nicx-telemetry/Makefile").read_text()
        luci = (root / "openwrt/luci-app-nicx-telemetry/Makefile").read_text()
        self.assertIn('PACKAGE_VERSION="$(PKG_VERSION)-r$(PKG_RELEASE)"', native)
        self.assertIn("LUCI_EXTRA_DEPENDS:=nicx-telemetry (=$(PKG_VERSION)-r$(PKG_RELEASE))", luci)

    def test_signed_luci_metadata_requires_exact_native_dependency(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        from apk_identity import check_luci_pair_dependency
        # Actual apk-tools adbdump dependency-section format.
        def report(dep):
            return "info:\n  depends: # 3 items\n    - libc\n    - luci-base\n    - " + dep + "\npaths: # 1 items\n"
        version = "2.0.0_beta1-r1"
        check_luci_pair_dependency(report("nicx-telemetry=" + version), version)
        for dep in ("nicx-telemetry", "nicx-telemetry>=2.0.0_beta1-r1",
                    "nicx-telemetry=2.0.0-r1", "nicx-telemetry=2.0.0_alpha1-r1"):
            with self.assertRaisesRegex(ValueError, "exact matching"):
                check_luci_pair_dependency(report(dep), version)
