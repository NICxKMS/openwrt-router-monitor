"""Safe Beta Preview real-key deployment preflight contracts; no network writes."""
import importlib.util
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch, Mock

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/"scripts"))
spec=importlib.util.spec_from_file_location("beta_preview_operator",ROOT/"scripts/deploy-private-alpha-preview.py")
operator=importlib.util.module_from_spec(spec)
spec.loader.exec_module(operator)


class PreviewDeploymentSafety(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path=Path(self.tmp.name)
        self.key="sb_publishable_"+("B"*28)

    def test_real_public_key_private_regular_file_only(self):
        f=self.path/"public-key"
        f.write_text(self.key+"\n")
        os.chmod(f,0o600)
        self.assertEqual(operator.browser_public_key(f),self.key)
        os.chmod(f,0o644)
        with self.assertRaises(ValueError):
            operator.browser_public_key(f)
        os.chmod(f,0o600)
        (self.path/"alias").symlink_to(f)
        with self.assertRaises(ValueError):
            operator.browser_public_key(self.path/"alias")
        for forged in ("sb_secret_"+"x"*28,"sb_publishable_fixture", "not-a-key"):
            f.write_text(forged+"\n")
            with self.subTest(forged=forged),self.assertRaises(ValueError):
                operator.browser_public_key(f)

    def make_dist(self, *, marker=None, html=None):
        dashboard=self.path/"dashboard"
        assets=dashboard/"assets"
        assets.mkdir(parents=True,exist_ok=True)
        worker=self.path/"worker.js"
        worker.write_bytes(b"worker script\n")
        name="index-Aa0Bb1.js"
        content=("const key='"+self.key+"',url='"+operator.load("preview_config_test","preview-config.py").PREVIEW_DATABASE+"';")
        if marker is not None:
            content=marker
        (assets/name).write_text(content)
        (dashboard/"index.html").write_text(html if html is not None else
                                              '<script type="module" crossorigin src="/assets/'+name+'"></script>')
        return dashboard,worker

    def manifest(self, **entry):
        return {"index.html": {"file": "assets/index-Aa0Bb1.js",
                                "isEntry": True, **entry}}

    def test_real_html_exact_entrypoint_and_byte_hashes(self):
        preview=operator.load("preview_config_test","preview-config.py")
        dash,worker=self.make_dist()
        report=operator.check_built_bytes(dash,worker,self.key,preview,self.manifest())
        self.assertEqual(report["main_js_path"],"/assets/index-Aa0Bb1.js")
        self.assertEqual(len(report["main_js_sha256"]),64)
        self.assertEqual(report["worker_sha256"],report["asset_sha256"]["worker.js"])
        self.assertEqual(report["asset_count"],3)
        self.assertEqual(report["total_bytes"],sum(p.stat().st_size for p in
                           [worker,dash/"index.html",dash/"assets/index-Aa0Bb1.js"]))

    def test_refuse_placeholder_production_key_or_ambiguous_assets(self):
        preview=operator.load("preview_config_test","preview-config.py")
        dash,worker=self.make_dist()
        production=preview.PRODUCTION_DATABASE
        for marker in ("const x='"+self.key+"', url='"+production+"';",
                       "const x='sb_secret_PRIVATE';",
                       "const x='sb_publishable_OLD_BETA_MISMATCH'"):
            (dash/"assets/index-Aa0Bb1.js").write_text(marker)
            with self.subTest(marker=marker[:25]),self.assertRaises(ValueError):
                operator.check_built_bytes(dash,worker,self.key,preview,self.manifest())
        (dash/"assets/index-Aa0Bb1.js").write_text(
            "const x='"+self.key+"', url='"+preview.PREVIEW_DATABASE+"';")
        (dash/"index.html").write_text('<script src="/assets/missing.js"></script>')
        with self.assertRaises(ValueError):
            operator.check_built_bytes(dash,worker,self.key,preview,self.manifest())
        (dash/"index.html").write_text(
            '<script src="/assets/index-Aa0Bb1.js"></script>'+
            '<script src="/assets/index-Aa0Bb1.js"></script>')
        with self.assertRaises(ValueError):
            operator.check_built_bytes(dash,worker,self.key,preview,self.manifest())

    def test_unreachable_decoy_does_not_attest_browser_key_or_beta(self):
        preview=operator.load("preview_config_test","preview-config.py")
        dashboard,worker=self.make_dist(marker="const boot=1;")
        decoy=dashboard/"assets/decoy-Aa123456.js"
        browser=dashboard/"assets/real-Aa123456.js"
        real="const key='"+self.key+"', url='"+preview.PREVIEW_DATABASE+"';"
        decoy.write_text(real)
        with self.assertRaises(ValueError):
            operator.check_built_bytes(dashboard,worker,self.key,preview,self.manifest())
        # A textual path in an unexecuted JS string is NOT a real import.
        # Vite's manifest is the authoritative static/dynamic import graph.
        (dashboard/"assets/index-Aa0Bb1.js").write_text(
            'const neverImported="./decoy-Aa123456.js";')
        with self.assertRaises(ValueError):
            operator.check_built_bytes(dashboard,worker,self.key,preview,self.manifest())
        (dashboard/"assets/index-Aa0Bb1.js").write_text(
            'const marker="./real-Aa123456.js"; import("./real-Aa123456.js");')
        browser.write_text(real)
        imported=self.manifest(dynamicImports=["src/real.ts"])
        imported["src/real.ts"]={"file":"assets/real-Aa123456.js"}
        proof=operator.check_built_bytes(dashboard,worker,self.key,preview,imported)
        self.assertEqual(proof["main_js_path"],"/assets/index-Aa0Bb1.js")
        with self.assertRaises(ValueError):
            operator.check_built_bytes(dashboard,worker,self.key,preview,
                                       self.manifest(dynamicImports=["missing_import"]))
        # Even unreachable assets cannot carry Production destinations.
        decoy.write_text(real+"const bad='"+preview.PRODUCTION_DATABASE+"';")
        with self.assertRaises(ValueError):
            operator.check_built_bytes(dashboard,worker,self.key,preview,imported)

    def test_security_guard_word_alone_is_not_an_embedded_secret(self):
        # Browser code is allowed to reject strings beginning sb_secret_.
        # Only a fully secret-shaped literal in an asset is unsafe.
        preview=operator.load("preview_config_test","preview-config.py")
        marker=("const project='"+preview.PREVIEW_DATABASE+"',key='"+self.key+
                "',guard='sb_secret_';")
        dash,worker=self.make_dist(marker=marker)
        self.assertEqual(operator.check_built_bytes(dash,worker,self.key,preview,self.manifest())["asset_count"],3)
        (dash/"assets/index-Aa0Bb1.js").write_text(marker+
              "const leaked='sb_secret_"+"Y"*32+"';")
        with self.assertRaises(ValueError):
            operator.check_built_bytes(dash,worker,self.key,preview,self.manifest())

    def test_no_production_routes_triggers_or_environment_in_generated_config(self):
        preview=operator.load("preview_config_test","preview-config.py")
        config=json.loads((ROOT/"apps/worker/wrangler.jsonc").read_text())
        self.assertEqual(operator.safe_config(preview,config),preview.PREVIEW_ORIGIN)
        with patch.dict(config,{"vars":dict(config["previews"]["vars"])},clear=False):
            with self.assertRaises(ValueError):
                operator.safe_config(preview,config)
        for mutation in ("routes","triggers"):
            altered=json.loads((ROOT/"apps/worker/wrangler.jsonc").read_text())
            altered["previews"][mutation]=config[mutation]
            with self.assertRaises(ValueError):
                operator.safe_config(preview,altered)

    def test_only_named_preview_cli_not_production_deploy(self):
        config=self.path/"config.json"
        config.write_text('{"vars":{"APP_ORIGIN":"https://beta.router.nicx.me"}}')
        command=operator.command_for_preview(config)
        self.assertEqual(command[5],"preview")
        self.assertEqual(command[6:],"--name beta --worker-name nicx-router-monitor --ignore-base-config --config".split()+[str(config)])
        self.assertNotIn("deploy",command)
        self.assertNotIn("versions",command)
        config.unlink()
        with self.assertRaises(ValueError):
            operator.command_for_preview(config)

    def test_existing_named_beta_secret_required_but_never_read_value(self):
        valid=json.dumps([{"name":"SUPABASE_SECRET_KEY","type":"secret_text"}])
        with patch.object(operator.subprocess,"run",return_value=Mock(stdout=valid)) as run:
            operator.check_existing_preview_secret()
            args=run.call_args.args[0]
            self.assertEqual(args[-5:],["--name","beta","--worker-name","nicx-router-monitor","--json"])
        wrong=[
            "NO_SUPABASE_SECRET_KEY",
            "{}",
            json.dumps([]),
            json.dumps([{"name":"NO_SUPABASE_SECRET_KEY","type":"secret_text"}]),
            json.dumps([{"name":"SUPABASE_SECRET_KEY","type":"plain_text"}]),
            json.dumps([{"name":"SUPABASE_SECRET_KEY","type":"secret_text"},
                        {"name":"PRODUCTION_SUPABASE_SECRET_KEY","type":"secret_text"}]),
        ]
        for text in wrong:
            with self.subTest(shape=text[:36]):
                with patch.object(operator.subprocess,"run",return_value=Mock(stdout=text)):
                    with self.assertRaises(ValueError):
                        operator.check_existing_preview_secret()

    def test_release_source_tag_only_pinned_alpha(self):
        self.assertEqual(operator.ALPHA_TAG,"v2.1.0-alpha.1")
        self.assertTrue(operator.SOURCE_SHA.fullmatch("a"*40))
        self.assertFalse(operator.SOURCE_SHA.fullmatch("A"*40))
        self.assertTrue(operator.RUN_ID.fullmatch("123"))
        self.assertFalse(operator.RUN_ID.fullmatch("0123"))
        workflow=(ROOT/".github/workflows/monitor-preview-update.yml").read_text()
        self.assertIn('check_private_activation_tag',workflow)
        self.assertNotIn('require_local_private_update_candidate()',workflow)

if __name__=="__main__":
    unittest.main()
