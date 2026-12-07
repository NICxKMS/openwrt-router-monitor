"""Native firmware SDK monitor package adapter: pure offline fail-closed tests.

Never invokes the real SDK, signer, SSH, router, hosted API, package installer
or signed release. Synthetic APKs are deliberately passed through mocked
verification to test *sequencing*, source binding and negative selection.
"""
from pathlib import Path
import hashlib
import importlib.util
import json
import os
import stat
import subprocess
import tempfile
import types
import unittest
from unittest.mock import Mock, patch

ROOT=Path(__file__).resolve().parents[2]
SPEC=importlib.util.spec_from_file_location("native_monitor_builder",
                                            ROOT/"scripts/build-monitor-apks.py")
builder=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(builder)


def artifact_fixture(path: Path):
    version="2.1.0_alpha1-r1"
    raw={
      f"nicx-telemetry-{version}.apk":b"synthetic-not-a-signed-apk",
      f"luci-app-nicx-telemetry-{version}.apk":b"synthetic-luci-not-signed",
      "packages.adb":b"synthetic-signed-index",
    }
    for name,data in raw.items():(path/name).write_bytes(data)
    expected_provenance={name:{"tree_sha256":"a"*64}
                         for name in builder.APKS}
    receipt={
      "tag":"v1.1.0",
      "build":{"build_id":"0"*32,"architecture":"aarch64_cortex-a53"},
      "exact_base":True,
      "recipes":expected_provenance,
      "assets":{name:hashlib.sha256(data).hexdigest() for name,data in raw.items()}
    }
    (path/"firmware.json").write_text(json.dumps(receipt))
    details={
      "version":version,"head":"f"*40,"build":receipt["build"],"fw_tag":"v1.1.0",
      "qualify":False,"apk":Path("/nonexistent/synthetic-pinned-apk"),
      "public":Path("/nonexistent/synthetic-public"),"public_digest":"0"*64,
      "pkg_builder":types.SimpleNamespace(recipe_provenance=lambda path:{"tree_sha256":"a"*64})
    }
    return receipt,details


class NativeSupplementalAdapterTest(unittest.TestCase):
    def test_only_supported_dependency_aware_builder_command(self):
        with patch.dict(os.environ,{"JIDU6111_FIRMWARE_CHANNEL":"stable"}):
            command=builder.builder_command(Path("/firmware"),"v1.1.0",
                         Path("/priv/key"),Path("/output"),jobs="8")
            self.assertIn("/firmware/scripts/package_build.py",command)
            self.assertIn("--exact-base",command)
            self.assertIn("--dependency-recipe",command)
            self.assertIn("nicx-telemetry="+str(ROOT/"openwrt/nicx-telemetry"),command)
            self.assertEqual(command[-1],"luci-app-nicx-telemetry")
            self.assertNotIn("--qualification-public-key",command)
            self.assertEqual(command[command.index("--jobs")+1],"8")
            qualifier=builder.builder_command(Path("/firmware"),"v1.1.0",
                         Path("/priv/key"),Path("/output"),qualify=True)
            self.assertEqual(qualifier[qualifier.index("--qualification-public-key")+1],
                             str(ROOT/"scripts/trust/firmware.pub"))
            self.assertIn("--exact-base",qualifier)
        source=(ROOT/"scripts/build-monitor-apks.py").read_text()
        shell=(ROOT/"scripts/build-monitor-apks.sh").read_text()
        for item in ('KEEP_SUPERSEDED="1"','KEEP_FAILED="1"','--exact-base',
                     'verify_apk_pair','check-build-space.py'):
            self.assertIn(item,source)
        self.assertNotIn("make -r -C",shell+source)
        self.assertNotIn("package/clean",shell+source)
        self.assertNotIn("GO_BUILD_CACHE_DIR",shell+source)
        self.assertIn('exec python3 -B "$repo/scripts/build-monitor-apks.py" "$@"',shell)

    def test_luci_source_bytes_preserved_in_firmware_native_build(self):
        recipe=(ROOT/"openwrt/luci-app-nicx-telemetry/Makefile").read_text()
        self.assertIn("LUCI_MINIFY_JS:=0",recipe)
        self.assertIn("LUCI_MINIFY_CSS:=0",recipe)
        self.assertLess(recipe.index("LUCI_MINIFY_JS:=0"),recipe.index("include $(TOPDIR)/feeds/luci/luci.mk"))
        self.assertLess(recipe.index("LUCI_MINIFY_CSS:=0"),recipe.index("include $(TOPDIR)/feeds/luci/luci.mk"))
        for name in ("LUCI_MINIFY_JS", "LUCI_MINIFY_CSS"):
            self.assertEqual(sum(line.startswith(name+":=0") for line in recipe.splitlines()),1)

    def test_luci_public_directory_modes_are_normalized_by_real_recipe_hook(self):
        # Reproduce private-source extraction with umask 077 without touching
        # source, SDK cache, signing keys, router, or hosted infrastructure.
        import shutil
        recipe=(ROOT/"openwrt/luci-app-nicx-telemetry/Makefile").read_text()
        label="define Build/Prepare/luci-app-nicx-telemetry\n"
        self.assertEqual(recipe.count(label),1)
        hook=recipe.split(label,1)[1].split("\nendef",1)[0]
        self.assertIn('-type d -exec chmod 0755 {} +',hook)
        with tempfile.TemporaryDirectory(prefix="nicx-luci-private-mode-fixture-") as tmp:
            build=Path(tmp)/"build"
            source=ROOT/"openwrt/luci-app-nicx-telemetry"
            shutil.copytree(source/"htdocs",build/"htdocs")
            shutil.copytree(source/"root",build/"root")
            files=[
                build/"htdocs/luci-static/resources/nicx-telemetry.css",
                build/"htdocs/luci-static/resources/view/nicx-telemetry.js",
                build/"root/usr/share/luci/menu.d/luci-app-nicx-telemetry.json",
                build/"root/usr/share/rpcd/acl.d/luci-app-nicx-telemetry.json",
            ]
            before={p.relative_to(build):hashlib.sha256(p.read_bytes()).hexdigest()
                    for p in files}
            dirs=sorted((p for p in build.rglob("*") if p.is_dir()),key=lambda p:len(p.parts),reverse=True)
            for p in files:p.chmod(0o600)
            for p in dirs:p.chmod(0o700)
            for p in (build/"htdocs",build/"root"):p.chmod(0o700)
            self.assertTrue(all(stat.S_IMODE(p.stat().st_mode)==0o700 for p in dirs))
            commands=hook.replace("$(PKG_BUILD_DIR)",str(build))
            subprocess.run(["sh","-eu","-c",commands],check=True,capture_output=True,timeout=10)
            self.assertTrue(all(stat.S_IMODE(p.stat().st_mode)==0o755
                                for p in [*dirs,build/"htdocs",build/"root"]))
            self.assertTrue(all(stat.S_IMODE(p.stat().st_mode)==0o644 for p in files))
            self.assertEqual({p.relative_to(build):hashlib.sha256(p.read_bytes()).hexdigest()
                              for p in files},before)

    def test_bad_firmware_channel_jobs_and_tag_refused(self):
        for env in ("", "production", "fake", "BETA"):
            with patch.dict(os.environ,{"JIDU6111_FIRMWARE_CHANNEL":env}):
                with self.subTest(env=env),self.assertRaises(ValueError):
                    builder.builder_command(Path("/firmware"),"v1.1.0",Path("a"),Path("b"))
        with patch.dict(os.environ,{"JIDU6111_FIRMWARE_CHANNEL":"stable"}):
            for jobs in ("1","2","0","16","-j8","eight"):
                with self.subTest(jobs=jobs),self.assertRaises(ValueError):
                    builder.builder_command(Path("/f"),"v1.1.0",Path("a"),Path("b"),jobs=jobs)
            for tag in ("", "main", "v01.1", "v1.1.0\n", "v1.1.0; rm -rf /",
                        "--test-key", "v1.1.0 beta"):
                with self.subTest(tag=tag),self.assertRaises(ValueError):
                    builder.builder_command(Path("/f"),tag,Path("a"),Path("b"))
        for tag in ("v1.1.0", "v3.1.0", "unknown", "v2.1.0\n"):
            with self.subTest(tag=tag),self.assertRaises(ValueError):
                builder._version(tag)
        self.assertEqual(builder._version("v2.1.0-alpha.1"),"2.1.0_alpha1-r1")

    def test_release_identity_fails_before_any_external_work(self):
        with patch.object(builder.subprocess,"check_output",
                          side_effect=AssertionError("unexpected Git or signer call")):
            with self.assertRaises(ValueError):
                builder.preflight(Path("/not-a-real-sdk"),"v1.0.0",
                                  "/not-an-output","/not-a-key","/not-a-public-key")

    def test_private_signer_file_mode_must_not_be_world_or_group_readable(self):
        with tempfile.TemporaryDirectory() as directory:
            key=Path(directory)/"operator.pem";key.write_text("synthetic-only")
            key.chmod(0o644)
            with patch.object(builder.subprocess,"check_output",
                              side_effect=AssertionError("unsafe file should not be read")):
                with self.assertRaises(ValueError):
                    builder._private_der(key)
            key.chmod(0o600)
            with patch.object(builder.subprocess,"check_output",return_value=b"test-DER") as run:
                self.assertEqual(builder._private_der(key),b"test-DER")
                self.assertEqual(run.call_count,1)

    def test_signed_receipt_and_exact_two_package_happy_path_with_stubbed_crypto(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)
            receipt,details=artifact_fixture(path)
            details["public"]=path/"synthetic-public.pem"
            details["public"].write_text("synthetic public key used ONLY with mocked signature")
            with patch.object(builder,"verify_apk_pair") as verify, \
                 patch.object(builder.subprocess,"run",
                              return_value=subprocess.CompletedProcess([],0,"","")) as native:
                packages,actual=builder.verify_native_output(path,details)
            self.assertEqual(actual,receipt)
            self.assertEqual(len(packages),2)
            self.assertEqual(packages[f"nicx-telemetry-{details['version']}.apk"]["arch"],
                             "aarch64_cortex-a53")
            self.assertEqual(packages[f"luci-app-nicx-telemetry-{details['version']}.apk"]["arch"],
                             "noarch")
            verify.assert_called_once()
            self.assertEqual(verify.call_args.args[-1],details["head"])
            self.assertEqual(native.call_count,1)
            self.assertIn("verify",native.call_args.args[0])

    def test_final_release_candidate_exactly_five_files_and_test_key_classification(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)
            source=path/"native-output";source.mkdir()
            receipt,details=artifact_fixture(source)
            packages={name:dict(name=name.split("-2.")[0],version=details["version"])
                      for name in receipt["assets"] if name.endswith(".apk")}
            expected=set(packages)|{"SOURCE_COMMIT","SIGNING_KEY_SHA256","SHA256SUMS"}
            # Mirrors verify-beta-candidate exact two APK + three marker set.
            for qualify in (False,True):
                destination=path/("test" if qualify else "official")
                builder.stage_release_output(source,destination,packages,details|{"qualify":qualify})
                self.assertEqual({f.name for f in destination.iterdir()},expected)
                self.assertEqual((destination/"SOURCE_COMMIT").read_text().strip(),details["head"])
                self.assertEqual(len((destination/"SHA256SUMS").read_text().splitlines()),2)
                self.assertFalse((destination/"NATIVE_BUILD_RECEIPT.json").exists())
                self.assertFalse((destination/"QUALIFICATION_ONLY").exists())

    def test_wrong_manifest_arch_source_hash_or_mixed_APKs_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)
            base,details=artifact_fixture(path)
            with patch.object(builder,"verify_apk_pair"),patch.object(builder.subprocess,"run"):
                mutations=[
                  ("wrong_sdk",lambda r: r["build"].update(build_id="1"*32)),
                  ("wrong_tag",lambda r: r.update(tag="v1.0.0")),
                  ("not_exact_base",lambda r: r.update(exact_base=False)),
                  ("test_key_not_allowed",lambda r: r.update(qualification_only=True)),
                  ("wrong_recipe",lambda r: r["recipes"]["nicx-telemetry"].update(tree_sha256="b"*64)),
                  ("missing_native_digest",lambda r: r["assets"].pop("nicx-telemetry-2.1.0_alpha1-r1.apk")),
                  ("wrong_index_digest",lambda r: r["assets"].update({"packages.adb":"0"*64})),
                  ("unexpected_asset",lambda r: r["assets"].update({"unrelated.apk":"0"*64})),
                ]
                for label,mutate in mutations:
                    example=json.loads(json.dumps(base))
                    mutate(example)
                    (path/"firmware.json").write_text(json.dumps(example))
                    with self.subTest(label=label),self.assertRaises(ValueError):
                        builder.verify_native_output(path,details)
                (path/"firmware.json").write_text(json.dumps(base))
                extra=path/"third-party-1.0.0-r1.apk";extra.write_bytes(b"wrong")
                with self.assertRaises(ValueError):
                    builder.verify_native_output(path,details)
                extra.unlink()
                original=path/"packages.adb";original.write_bytes(b"tampered index")
                with self.assertRaises(ValueError):
                    builder.verify_native_output(path,details)


if __name__=="__main__":
    unittest.main()
