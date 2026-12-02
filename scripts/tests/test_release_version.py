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

    def test_legacy_web_gate_does_not_disable_native_apk_versioning(self):
        for tag in ("v1.1.5", "v1.1.5-beta.2"):
            ReleaseVersion.parse(tag).require_legacy_web_release()
        for tag in ("v2.0.0", "v2.0.0-beta.1", "v3.0.0"):
            with self.subTest(tag=tag), self.assertRaisesRegex(ValueError, "native V2 web bundle"):
                ReleaseVersion.parse(tag).require_legacy_web_release()
        self.assertEqual(ReleaseVersion.parse("v2.0.0-beta.1").apk_version, "2.0.0_beta1-r1")

    def test_rejects_versions_outside_the_two_channels(self):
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
