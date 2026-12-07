#!/usr/bin/env python3
"""Prepare ordinary private Preview updates without live provider credentials.

The output is rehearsal-only. Official release and first-cutover gates stay intact.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from release_version import ReleaseVersion
from schema_identity import ROOT


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def rehearse_web():
    """Synthetic-key build only; can be exercised in an isolated PR checkout."""
    bundle = load("monitor_bundle", "monitor-bundle.py")
    preview = load("preview_config", "preview-config.py")
    config_path = ROOT / "apps/worker/wrangler.jsonc"
    config = json.loads(config_path.read_text())
    preview.validate(config)
    database = bundle.database_for_build(config, "alpha")
    with tempfile.TemporaryDirectory(prefix="nicx-private-preview-rehearsal-") as work:
        scratch = Path(work)
        env = bundle.build_environment(scratch, database, "sb_publishable_fixture_only", "alpha")
        dashboard, worker = scratch / "dashboard", scratch / "worker"
        subprocess.run(["pnpm", "--filter", "@nicx/dashboard", "build", "--outDir", str(dashboard)],
                       cwd=ROOT, env=env, check=True, timeout=300)
        subprocess.run(["pnpm", "--filter", "@nicx/worker", "exec", "wrangler", "versions",
                        "upload", "--config", str(config_path), "--dry-run", "--outdir",
                        str(worker), "--assets", str(dashboard)],
                       cwd=ROOT, env=env, check=True, timeout=180)
        bundle.check_local_preview(scratch, worker / "index.js", dashboard, config, env)
    return preview.PREVIEW_ORIGIN


def prepare(commit, run_id, tag):
    version = ReleaseVersion.parse(tag)
    version.require_local_private_update_candidate()
    gate = load("integration_gate", "check-alpha-integration.py")
    identity = gate.qualify(commit, run_id, tag)
    origin = rehearse_web()
    if gate.qualify(commit, run_id, tag) != identity:
        raise ValueError("Source or CI attempt changed during Preview preparation")
    return {"scope": "offline rehearsal only; no signing, installation or activation",
            "source": identity, "apk_version": version.apk_version,
            "native_arch": "aarch64_cortex-a53", "luci_arch": "noarch",
            "preview_origin": origin, "preview_dry_run": True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--ci-run", required=True)
    parser.add_argument("--release-tag", required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(prepare(args.source_commit, args.ci_run, args.release_tag), sort_keys=True))
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        print("Private Preview preparation failed: " + type(error).__name__, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
