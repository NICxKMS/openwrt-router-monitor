#!/usr/bin/env python3
"""Owner-only exact-source Beta named Preview activation; no Production writes.

The default is OFFLINE preflight. --apply writes ONLY the named Cloudflare
Preview 'beta' after exact 14-job protected Beta push CI, isolated configuration,
native Worker dry-run byte comparison and a real browser-public Beta key.
Does not create owner/telemetry records, alter Supabase, sign APKs or publish.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

from schema_identity import ROOT
from release_version import ReleaseVersion

ALPHA_TAG = "v2.1.0-alpha.1"
PREVIEW_NAME = "beta"
WORKER_NAME = "nicx-router-monitor"
SOURCE_SHA = re.compile(r"[a-f0-9]{40}", re.ASCII)
RUN_ID = re.compile(r"[1-9][0-9]{0,19}", re.ASCII)
PUBLIC_KEY = re.compile(r"sb_publishable_[A-Za-z0-9_-]{8,400}", re.ASCII)
MAX_BUILD_FILES = 512
MAX_BUILD_BYTES = 64 * 1024 * 1024


def load(name: str, relative: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def browser_public_key(path: Path) -> str:
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
            or (stat.S_IMODE(info.st_mode) & 0o077) or info.st_size > 1024):
        raise ValueError("Browser publishable key file is not a private regular file")
    key = path.read_text(encoding="ascii").strip()
    if not PUBLIC_KEY.fullmatch(key):
        raise ValueError("Only an exact browser-safe publishable key is allowed")
    return key


def safe_config(preview, config: dict) -> str:
    origin = preview.validate(config)
    if (origin != preview.PREVIEW_ORIGIN
            or config["previews"]["vars"]["SUPABASE_URL"] != preview.PREVIEW_DATABASE
            or config["vars"]["SUPABASE_URL"] != preview.PRODUCTION_DATABASE):
        raise ValueError("Expected strictly isolated named Beta Preview")
    return origin


def check_built_bytes(dashboard: Path, worker: Path, public_key: str, preview, manifest: dict) -> dict:
    if not (dashboard / "index.html").is_file() or not worker.is_file():
        raise ValueError("Missing built Preview assets/Worker")
    members = [p for p in sorted(dashboard.rglob("*")) if p.is_file()]
    if (not members or len(members) + 1 > MAX_BUILD_FILES
            or any(p.is_symlink() for p in members) or worker.is_symlink()):
        raise ValueError("Unverified or oversized Preview asset set")
    size = worker.stat().st_size + sum(p.stat().st_size for p in members)
    if size <= 0 or size > MAX_BUILD_BYTES:
        raise ValueError("Preview assets exceed bound")
    scripts = {p.relative_to(dashboard).as_posix(): p.read_bytes()
               for p in members if p.suffix == ".js"}
    # Inspect ALL assets for leaked Production destinations/secrets, but prove
    # the required Beta key and URL only from actual browser-reachable chunks.
    # An unreferenced decoy .js file is never valid release attestation.
    script_bytes = b"".join(scripts.values())
    if (preview.PRODUCTION_DATABASE.encode() in script_bytes
            or re.search(rb"sb_secret_[A-Za-z0-9_-]{8,}", script_bytes)):
        raise ValueError("Unsafe browser asset")
    result = {}
    for p in [worker, *members]:
        name = "worker.js" if p == worker else "dashboard/" + p.relative_to(dashboard).as_posix()
        result[name] = hashlib.sha256(p.read_bytes()).hexdigest()
    references = re.findall(rb'src="/(assets/index-[A-Za-z0-9_-]+\.js)"',
                            (dashboard / "index.html").read_bytes())
    if len(references) != 1:
        raise ValueError("Ambiguous built dashboard entrypoint")
    entry = "dashboard/" + references[0].decode("ascii")
    if entry not in result:
        raise ValueError("Built dashboard script was not included in attested assets")
    # Vite's own build manifest is the authoritative module import graph.
    # Do not infer reachable imports from arbitrary JS strings: an unused
    # "assets/decoy.js" literal can otherwise certify forged Beta bindings.
    if not isinstance(manifest, dict) or not 0 < len(manifest) <= MAX_BUILD_FILES:
        raise ValueError("Missing bounded Vite build manifest")
    entries = [(k, v) for k, v in manifest.items()
               if isinstance(v, dict) and v.get("isEntry") is True]
    if (len(entries) != 1 or entries[0][1].get("file")
            != references[0].decode("ascii")):
        raise ValueError("HTML entrypoint disagrees with Vite manifest")
    visited = set()
    queue = [entries[0][0]]
    reachable = []
    while queue:
        name = queue.pop()
        if name in visited:
            continue
        row = manifest.get(name)
        if not isinstance(row, dict) or len(visited) >= MAX_BUILD_FILES:
            raise ValueError("Vite import graph has an invalid node")
        path = row.get("file")
        if (not isinstance(path, str)
                or not re.fullmatch(r"assets/[A-Za-z0-9_-]+\.js", path)
                or path not in scripts):
            raise ValueError("Vite imported chunk is absent or unsafe")
        visited.add(name)
        reachable.append(scripts[path])
        for field in ("imports", "dynamicImports"):
            dependencies = row.get(field, [])
            if not isinstance(dependencies, list):
                raise ValueError("Malformed Vite import list")
            for dependency in dependencies:
                if not isinstance(dependency, str) or dependency not in manifest:
                    raise ValueError("Missing Vite import metadata")
                if dependency not in visited:
                    queue.append(dependency)
    exposed = b"".join(reachable)
    if (public_key.encode() not in exposed
            or preview.PREVIEW_DATABASE.encode() not in exposed):
        raise ValueError("Actual browser entrypoint graph lacks isolated Beta configuration")
    return {"asset_count": len(result), "total_bytes": size,
            "worker_sha256": result["worker.js"],
            "index_sha256": result["dashboard/index.html"],
            "main_js_path": "/" + references[0].decode("ascii"),
            "main_js_sha256": result[entry],
            "asset_sha256": result}


def command_for_preview(config_path: Path) -> list[str]:
    if not config_path.is_file() or config_path.is_symlink():
        raise ValueError("No verified, regular Beta deployment configuration")
    return ["pnpm", "--filter", "@nicx/worker", "exec", "wrangler", "preview",
            "--name", PREVIEW_NAME, "--worker-name", WORKER_NAME,
            "--ignore-base-config", "--config", str(config_path)]


def check_existing_preview_secret() -> None:
    # The existing named beta Preview owns its own secret; never read its value
    # or inherit a Production secret. No mutation is permitted here.
    result = subprocess.run(
        ["pnpm", "--filter", "@nicx/worker", "exec", "wrangler", "preview",
         "secret", "list", "--name", PREVIEW_NAME, "--worker-name", WORKER_NAME,
         "--json"],
        cwd=ROOT, capture_output=True, text=True, timeout=60, check=True)
    try:
        names = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise ValueError("Named Beta Preview secret inventory was not JSON") from exc
    # An unexpected extra named secret could contain privileged Production
    # credentials. Never accept mere substrings like NO_SUPABASE_SECRET_KEY.
    if (not isinstance(names, list) or len(names) != 1
            or not isinstance(names[0], dict)
            or names[0].get("name") != "SUPABASE_SECRET_KEY"
            or names[0].get("type") != "secret_text"):
        raise ValueError("Named Beta Preview has unexpected secret bindings")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source-commit", required=True)
    ap.add_argument("--ci-run", required=True)
    ap.add_argument("--release-tag", default=ALPHA_TAG)
    ap.add_argument("--browser-public-key-file", required=True, type=Path)
    ap.add_argument("--apply", action="store_true", help="Actually update ONLY named Beta Preview")
    args = ap.parse_args()
    if (not SOURCE_SHA.fullmatch(args.source_commit)
            or not RUN_ID.fullmatch(args.ci_run) or args.release_tag != ALPHA_TAG):
        raise ValueError("Only exact private 2.1 Alpha source and canonical push-CI identity supported")
    ReleaseVersion.parse(args.release_tag).require_local_private_update_candidate()
    key = browser_public_key(args.browser_public_key_file)
    gate = load("alpha_ci_gate", "check-alpha-integration.py")
    preview = load("native_preview_config", "preview-config.py")
    bundle = load("monitor_web_bundle", "monitor-bundle.py")
    config_path = ROOT / "apps/worker/wrangler.jsonc"
    config = json.loads(config_path.read_text())
    safe_config(preview, config)
    identity = gate.qualify(args.source_commit, args.ci_run, args.release_tag)
    with tempfile.TemporaryDirectory(prefix="nicx-beta-preview-preflight-") as tmp:
        work = Path(tmp)
        env = bundle.build_environment(work, preview.PREVIEW_DATABASE, key, "alpha")
        dashboard, worker = work / "dashboard", work / "worker"
        subprocess.run(["pnpm", "--filter", "@nicx/dashboard", "build",
                        "--outDir", str(dashboard), "--manifest"],
                       cwd=ROOT, env=env, check=True, timeout=300)
        manifest_path = dashboard / ".vite/manifest.json"
        if (not manifest_path.is_file() or manifest_path.is_symlink()
                or manifest_path.stat().st_size > 512_000):
            raise ValueError("Vite did not produce an exact bounded build manifest")
        manifest_bytes = manifest_path.read_bytes()
        manifest = json.loads(manifest_bytes)
        manifest_sha256 = hashlib.sha256(manifest_bytes).hexdigest()
        # The manifest drives verification only; never publish internal source
        # input paths as browser assets or let it change the Worker dry-run.
        manifest_path.unlink()
        manifest_path.parent.rmdir()
        subprocess.run(["pnpm", "--filter", "@nicx/worker", "exec", "wrangler",
                        "versions", "upload", "--config", str(config_path),
                        "--dry-run", "--outdir", str(worker), "--assets", str(dashboard)],
                       cwd=ROOT, env=env, check=True, timeout=180)
        compiled = worker / "index.js"
        bundle.check_local_preview(work, compiled, dashboard, config, env)
        evidence = check_built_bytes(dashboard, compiled, key, preview, manifest)
        evidence["vite_manifest_sha256"] = manifest_sha256
        built_worker = work / "worker.js"
        if (hashlib.sha256(built_worker.read_bytes()).hexdigest()
                != evidence["worker_sha256"]):
            raise ValueError("Preview dry-run changed pinned Worker bytes")
        deployment = work / "preview-wrangler.json"
        generated = json.loads(deployment.read_text())
        if (generated.get("vars") != config["previews"]["vars"]
                or generated.get("ratelimits") != config["previews"]["ratelimits"]
                or "routes" in generated or "triggers" in generated
                or not generated.get("no_bundle")):
            raise ValueError("Deployment config includes forbidden non-Beta bindings")
        evidence.update({"scope": "named Beta Preview only",
                         "source_commit": args.source_commit,
                         "ci_run": args.ci_run, "release_tag": args.release_tag,
                         "ci_attempt": identity["ci_attempt"],
                         "beta_origin": preview.PREVIEW_ORIGIN,
                         "dry_run_only": not args.apply})
        if not args.apply:
            # Print only hashes and nonsecret identity; key never printed.
            print(json.dumps({k: v for k, v in evidence.items()
                              if k != "asset_sha256"}, sort_keys=True))
            return 0
        check_existing_preview_secret()
        if gate.qualify(args.source_commit, args.ci_run, args.release_tag) != identity:
            raise ValueError("Source/CI changed across Preview build boundary")
        # The generated config has *no* Production routes or Cron and binds
        # the exact verified Worker bytes and dashboard files. The native
        # Wrangler preview command, never deploy/versions upload, is the
        # only live mutation permitted by this script.
        cmd = command_for_preview(deployment)
        clean_env = dict(os.environ, WRANGLER_SEND_METRICS="false")
        for secret in ("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY",
                       "SUPABASE_DB_URL", "VITE_SUPABASE_ANON_KEY"):
            clean_env.pop(secret, None)
        result = subprocess.run(cmd, cwd=ROOT, env=clean_env, check=True,
                                timeout=240, capture_output=True, text=True)
        if result.returncode != 0:
            raise ValueError("Cloudflare named Beta Preview deployment failed")
        # A new Preview deployment must retain exactly its own single Beta
        # service secret; never infer persistence from an earlier deployment.
        check_existing_preview_secret()
        # Wrangler stdout is not forwarded (could contain bindings); report
        # only attested bytes/identity. UI02 independently checks live URLs.
        print(json.dumps({k: v for k, v in evidence.items()
                          if k != "asset_sha256"}, sort_keys=True))
        return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, UnicodeError, subprocess.SubprocessError) as exc:
        # Never echo browser key, private Cloudflare bindings or authenticated
        # router/DB content into logs on a failure path.
        print("Private Beta Preview qualification or activation refused: "
              + type(exc).__name__, file=sys.stderr)
        sys.exit(1)
