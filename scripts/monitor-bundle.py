#!/usr/bin/env python3
"""Build or unpack the fixed Worker and dashboard bytes for a production promotion."""

import argparse
from contextlib import contextmanager
import gzip
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from release_version import ReleaseVersion
from schema_identity import schema_identity
from release_source import verify_source, verify_local_alpha_source, verify_local_private_update_source

ROOT = Path(__file__).resolve().parents[1]
MONITOR = ROOT
REQUIRED = {"bundle.json", "worker.js", "dashboard/index.html"}
MAX_BYTES = 96 * 1024 * 1024
MAX_MEMBERS = 4096
PRIVATE_UPDATE_ARCHIVE = "monitor-private-update-candidate.tar.gz"
PRIVATE_UPDATE_KEY = "sb_publishable_fixture_only"


def bundle_path(name):
    path = PurePosixPath(name)
    if str(path) != name or path.is_absolute() or ".." in path.parts or "\\" in name:
        raise ValueError(f"Unsafe bundle path: {name!r}")
    if name in {"bundle.json", "worker.js"} or (len(path.parts) > 1 and path.parts[0] == "dashboard"):
        return path
    raise ValueError(f"Unexpected bundle file: {name!r}")


@contextmanager
def bounded_bundle(source):
    """Bound decompression before TAR interprets any metadata records."""
    # Allow regular headers, padding, extended pathname records and TAR
    # record alignment, independently of the regular payload budget.
    budget = MAX_BYTES + MAX_MEMBERS * 4096 + tarfile.RECORDSIZE * 2
    with tempfile.TemporaryFile() as decoded, gzip.GzipFile(fileobj=source) as compressed:
        remaining = budget
        while True:
            chunk = compressed.read(min(1024 * 1024, remaining + 1))
            if len(chunk) > remaining:
                raise ValueError("Monitoring bundle exceeds decompressed archive budget")
            if not chunk:
                break
            decoded.write(chunk)
            remaining -= len(chunk)
        decoded.seek(0)
        with tarfile.open(fileobj=decoded, mode="r:") as archive:
            yield archive


def bundle_members(archive):
    """Read bounded regular archive members and strict provenance; no extraction."""
    files = {}
    size = 0
    for member in archive:
        path = bundle_path(member.name)
        size += member.size
        if (not member.isfile() or member.size < 0 or path in files
                or size > MAX_BYTES or len(files) >= MAX_MEMBERS):
            raise ValueError("Unsafe or oversized monitoring bundle")
        files[path] = member
    if not REQUIRED <= {str(file) for file in files}:
        raise ValueError("The monitoring bundle is incomplete")
    entry = files[PurePosixPath("bundle.json")]
    if entry.size > 4096:
        raise ValueError("Invalid bundle provenance")

    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate bundle provenance field")
            result[key] = value
        return result

    with archive.extractfile(entry) as file:
        metadata = json.load(file, object_pairs_hook=unique_object)
    if not isinstance(metadata, dict):
        raise ValueError("Invalid bundle provenance")
    return files, metadata


def local_beta_metadata(source_commit, release_tag):
    """Expected metadata for an offline-only first V2 Beta bundle.

    This is not a release authorization, a runtime parity proof, or a hosted
    schema witness. The existing official release gate stays independent.
    """
    version = ReleaseVersion.parse(release_tag)
    if version.series != "2.0" or version.channel != "beta":
        raise ValueError("Expected a local V2.0 Beta candidate")
    return local_candidate_metadata(source_commit, release_tag, version.channel)


def local_alpha_metadata(source_commit, release_tag):
    ReleaseVersion.parse(release_tag).require_local_alpha_release()
    return local_candidate_metadata(source_commit, release_tag, "alpha")


def local_private_update_metadata(source_commit, release_tag):
    ReleaseVersion.parse(release_tag).require_local_private_update_candidate()
    return {**local_candidate_metadata(source_commit, release_tag, "alpha"),
            "candidate_kind": "private-preview-update", "synthetic_browser_key": True}


def local_candidate_metadata(source_commit, release_tag, channel):
    schema = schema_identity(source_commit, ROOT)
    # Read configuration at the same immutable source as the selected schema.
    raw = subprocess.check_output(
        ["git", "--no-replace-objects", "show", source_commit + ":apps/worker/wrangler.jsonc"],
        cwd=ROOT, stderr=subprocess.DEVNULL, timeout=15)
    database = database_for_build(json.loads(raw), channel)
    return {"candidate_only": True, "protocol": 2,
            "source_commit": source_commit, "release_tag": release_tag,
            "channel": channel, "supabase_url": database,
            "schema_sha256": schema["schema_sha256"]}


def official_metadata(source_commit, release_tag):
    """Expected V2 release metadata; source identity, not approval."""
    version = ReleaseVersion.parse(release_tag)
    version.require_native_package_release()
    schema = schema_identity(source_commit, ROOT)
    raw = subprocess.check_output(
        ["git", "--no-replace-objects", "show", source_commit + ":apps/worker/wrangler.jsonc"],
        cwd=ROOT, stderr=subprocess.DEVNULL, timeout=15)
    database = database_for_build(json.loads(raw), version.channel)
    return {"protocol": 2, "source_commit": source_commit, "release_tag": release_tag,
            "channel": version.channel, "supabase_url": database,
            "schema_sha256": schema["schema_sha256"]}


def inspect_release_bundle(archive_path, source_commit, release_tag):
    """Offline immutable release metadata validation only; no extraction."""
    expected = official_metadata(source_commit, release_tag)
    return inspect_bundle_identity(archive_path, expected, "Release bundle provenance mismatch")


def inspect_local_beta(archive_path, source_commit, release_tag):
    """Verify local-only bundle provenance and limits without unpack/deploy."""
    expected = local_beta_metadata(source_commit, release_tag)
    result = inspect_bundle_identity(archive_path, expected, "Local Beta bundle provenance mismatch")
    result["scope"] = "offline bundle identity only; no release or deployment readiness"
    return result


def inspect_local_alpha(archive_path, source_commit, release_tag):
    expected = local_alpha_metadata(source_commit, release_tag)
    result = inspect_bundle_identity(archive_path, expected, "Local Alpha bundle provenance mismatch")
    result["scope"] = "offline bundle identity only; no release or deployment readiness"
    return result


def inspect_local_private_update(archive_path, source_commit, release_tag):
    if archive_path.name != PRIVATE_UPDATE_ARCHIVE:
        raise ValueError("Expected the private-update candidate-only archive name")
    expected = local_private_update_metadata(source_commit, release_tag)
    result = inspect_bundle_identity(archive_path, expected, "Private update candidate provenance mismatch")
    result["scope"] = "offline artifact identity only; no upgrade compatibility or deployment readiness"
    return result


def inspect_bundle_identity(archive_path, expected, mismatch):
    if (archive_path.is_symlink() or not archive_path.is_file()
            or archive_path.stat().st_size > MAX_BYTES):
        raise ValueError("Invalid monitoring bundle")
    with archive_path.open("rb") as source:
        with bounded_bundle(source) as archive:
            _, metadata = bundle_members(archive)
            # JSON equality via serialization distinguishes booleans from ints.
            if json.dumps(metadata, sort_keys=True) != json.dumps(expected, sort_keys=True):
                raise ValueError(mismatch)
        source.seek(0)
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    return {"metadata": expected, "bundle_sha256": digest}


def unpack(archive_path, destination, expected_commit, expected_tag=None):
    if destination.exists():
        raise ValueError("Bundle extraction needs a new destination")
    with archive_path.open("rb") as source, bounded_bundle(source) as archive:
        files, metadata = bundle_members(archive)
        # A local rehearsal bundle must never enter the ordinary deployment
        # extraction path, even through an untagged compatibility call.
        if "candidate_only" in metadata:
            raise ValueError("Local candidate cannot be unpacked as a release bundle")
        if metadata.get("source_commit") != expected_commit:
            raise ValueError("Bundle source commit differs from the approved source")
        if expected_tag is not None:
            version = ReleaseVersion.parse(expected_tag)
            version.require_native_package_release()
            version.require_official_release()
            expected = official_metadata(expected_commit, expected_tag)
            if json.dumps(metadata, sort_keys=True) != json.dumps(expected, sort_keys=True):
                raise ValueError("Release bundle provenance mismatch")
        destination.mkdir(mode=0o700)
        try:
            for path, member in files.items():
                output = destination / path
                output.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(member) as source, output.open("xb") as target:
                    shutil.copyfileobj(source, target)
        except BaseException:
            shutil.rmtree(destination)
            raise


def pack(destination, worker, dashboard, source_commit, release_tag=None, database=None):
    provenance = {"source_commit": source_commit}
    if release_tag is not None:
        version = ReleaseVersion.parse(release_tag)
        version.require_native_package_release()
        version.require_official_release()
        provenance = official_metadata(source_commit, release_tag)
        if database != provenance["supabase_url"]:
            raise ValueError("Release database target differs from committed source")
    write_bundle(destination, worker, dashboard, provenance)


def write_bundle(destination, worker, dashboard, provenance):
    assets = sorted(dashboard.rglob("*"))
    if (worker.is_symlink() or dashboard.is_symlink() or not worker.is_file()
            or not (dashboard / "index.html").is_file()):
        raise ValueError("Worker bundle or dashboard build is missing or not regular")
    if any(file.is_symlink() or not (file.is_file() or file.is_dir()) for file in assets):
        raise ValueError("Dashboard assets must be regular files")
    metadata = json.dumps(provenance, sort_keys=True).encode()
    files = [("worker.js", worker)]
    files.extend(("dashboard/" + file.relative_to(dashboard).as_posix(), file)
                 for file in assets if file.is_file())
    if 1 + len(files) > MAX_MEMBERS:
        raise ValueError("Monitoring bundle exceeds the allowed file count")
    entries = []
    for name, path in files:
        bundle_path(name)
        entry = tarfile.TarInfo(name)
        entry.size = path.stat().st_size
        entries.append((entry, path))
    if len(metadata) + sum(entry.size for entry, _ in entries) > MAX_BYTES:
        raise ValueError("Monitoring bundle exceeds the allowed uncompressed size")
    with destination.open("xb") as output:
        try:
            with gzip.GzipFile(fileobj=output, filename="", mode="wb", mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode="w") as archive:
                    entry = tarfile.TarInfo("bundle.json")
                    entry.size = len(metadata)
                    archive.addfile(entry, io.BytesIO(metadata))
                    for entry, path in entries:
                        with path.open("rb") as asset:
                            archive.addfile(entry, asset)
        except BaseException:
            destination.unlink(missing_ok=True)
            raise


def build_environment(scratch, supabase_url, publishable_key, channel="stable"):
    env = {name: os.environ[name] for name in ("PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ") if name in os.environ}
    env.update(
        HOME=str(scratch),
        TMPDIR=str(scratch),
        XDG_CONFIG_HOME=str(scratch / "config"),
        XDG_CACHE_HOME=str(scratch / "cache"),
        XDG_DATA_HOME=str(scratch / "data"),
        CI="true",
        VITE_SUPABASE_URL=supabase_url,
        VITE_SUPABASE_ANON_KEY=publishable_key,
        VITE_API_URL="",
        VITE_MONITOR_CHANNEL=channel,
        WRANGLER_SEND_METRICS="false",
        WRANGLER_LOG_PATH=str(scratch / "logs"),
    )
    return env


def database_for_build(config, channel):
    production = config["vars"]["SUPABASE_URL"]
    if not re.fullmatch(r"https://[a-z0-9]{20}\.supabase\.co", production):
        raise ValueError("Invalid Production Supabase target")
    if channel not in ("stable", "alpha", "beta"):
        raise ValueError("Expected Stable, Alpha or Beta channel")
    if channel == "stable":
        return production
    database = config.get("previews", {}).get("vars", {}).get("SUPABASE_URL", "")
    if not re.fullmatch(r"https://[a-z0-9]{20}\.supabase\.co", database) or database == production:
        raise ValueError("Beta requires an HTTPS Supabase project distinct from Production")
    return database


def check_local_preview(scratch, worker, dashboard, config, env):
    """Validate the actual built bytes with an isolated Preview dry-run."""
    bundle_worker = scratch / "worker.js"
    shutil.copyfile(worker, bundle_worker)
    preview = scratch / "preview-wrangler.json"
    subprocess.run([sys.executable, "-B", str(ROOT / "scripts/preview-config.py"),
                    "--bundle", str(scratch), "--output", str(preview)],
                   cwd=MONITOR, env=env, check=True, timeout=60)
    generated = json.loads(preview.read_text())
    expected = config["previews"]
    if ("routes" in generated or "triggers" in generated
            or generated.get("vars") != expected["vars"]
            or generated.get("ratelimits") != expected["ratelimits"]
            or generated.get("no_bundle") is not True
            or generated.get("main") != str(bundle_worker.resolve())
            or generated.get("assets") != dict(config["assets"], directory=str(dashboard.resolve()))):
        raise ValueError("Generated local Preview configuration is not isolated")
    subprocess.run(["pnpm", "--filter", "@nicx/worker", "exec", "wrangler", "deploy",
                    "--config", str(preview), "--dry-run", "--outdir",
                    str(scratch / "preview-worker")],
                   cwd=MONITOR, env=env, check=True, timeout=120)
    preview_worker = scratch / "preview-worker/worker.js"
    if (preview_worker.is_symlink() or not preview_worker.is_file()
            or preview_worker.read_bytes() != bundle_worker.read_bytes()):
        raise ValueError("Preview dry-run changed the verified Worker bytes")


def build(destination, source_commit, channel, release_tag=None, *, local_beta=False,
          local_alpha=False, local_private_update=False):
    if sum((local_beta, local_alpha, local_private_update)) > 1:
        raise ValueError("Choose one local candidate channel")
    if local_beta or local_alpha or local_private_update:
        if local_private_update:
            if channel != "alpha" or release_tag is None:
                raise ValueError("Private update candidate requires an explicit Alpha tag")
            verify_local_private_update_source(source_commit, release_tag)
            provenance = local_private_update_metadata(source_commit, release_tag)
        elif local_alpha:
            if channel != "alpha" or release_tag is None:
                raise ValueError("Local candidate requires an explicit Alpha tag")
            verify_local_alpha_source(source_commit, release_tag)
            provenance = local_alpha_metadata(source_commit, release_tag)
        else:
            if channel != "beta" or release_tag is None:
                raise ValueError("Local candidate requires an explicit Beta tag")
            provenance = local_beta_metadata(source_commit, release_tag)
        if destination.name != (PRIVATE_UPDATE_ARCHIVE if local_private_update else "monitor-candidate.tar.gz"):
            raise ValueError("Local candidate must use the candidate-only archive name")
        if destination.is_symlink():
            raise FileExistsError("Bundle output already exists as a symlink")
        destination = destination.parent.resolve() / destination.name
        if destination.is_relative_to(ROOT.resolve()):
            raise ValueError("Local candidate output must be outside the source checkout")
        if destination.exists():
            raise FileExistsError("Local candidate output already exists")
    else:
        if release_tag is None:
            raise ValueError("Official bundle build requires an explicit V2 release tag")
        version = ReleaseVersion.parse(release_tag)
        version.require_native_package_release()
        version.require_official_release()
        verify_source(source_commit, release_tag)
        provenance = official_metadata(source_commit, release_tag)
        if destination.name != "monitor-bundle.tar.gz":
            raise ValueError("Official build requires the release archive name")
        if destination.is_symlink():
            raise FileExistsError("Bundle output already exists as a symlink")
        destination = destination.parent.resolve() / destination.name
        if destination.is_relative_to(ROOT.resolve()) or destination.exists():
            raise ValueError("Official bundle requires new output outside the source checkout")
    key = PRIVATE_UPDATE_KEY if local_private_update else os.environ.get("VITE_SUPABASE_ANON_KEY", "")
    if not re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]+", key):
        raise ValueError(f"Set VITE_SUPABASE_ANON_KEY to the {channel} browser publishable key")
    config_path = MONITOR / "apps/worker/wrangler.jsonc"
    database = database_for_build(json.loads(config_path.read_text()), channel)
    if release_tag is not None and ReleaseVersion.parse(release_tag).channel != channel:
        raise ValueError("Release tag and bundle channel differ")
    with tempfile.TemporaryDirectory(prefix="nicx-monitor-bundle-") as work:
        scratch = Path(work)
        env = build_environment(scratch, database, key, channel)
        actual = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, env=env, text=True).strip()
        status = subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, env=env, text=True)
        if actual != source_commit or status:
            raise ValueError("Build a monitor bundle from a clean checkout of the exact candidate")
        if database != provenance["supabase_url"]:
            raise ValueError("Bundle database target differs from committed source")
        # Both publication and candidate builds require the same V2 isolation.
        subprocess.run([sys.executable, "-B", str(ROOT / "scripts/preview-config.py"), "--check"],
                       cwd=MONITOR, env=env, check=True)
        if "DATABASE_CRON_OWNS_MAINTENANCE" in json.loads(config_path.read_text())["vars"]:
            raise ValueError("Bundle requires the pure V2 Worker configuration")
        dashboard = scratch / "dashboard"
        worker = scratch / "worker"
        subprocess.run(["pnpm", "--filter", "@nicx/dashboard", "build", "--outDir", str(dashboard)],
                       cwd=MONITOR, env=env, check=True)
        subprocess.run(["pnpm", "--filter", "@nicx/worker", "exec", "wrangler", "versions", "upload",
                        "--config", str(config_path), "--dry-run", "--outdir", str(worker),
                        "--assets", str(dashboard)],
                       cwd=MONITOR, env=env, check=True)
        # Check isolated Preview bindings against the actual generated bytes,
        # not just the input configuration or production-oriented bundler.
        if channel in ("alpha", "beta"):
            check_local_preview(scratch, worker / "index.js", dashboard,
                                json.loads(config_path.read_text()), env)
        # Fail if tracked or untracked source changed during the build.
        if (subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, env=env, text=True).strip() != source_commit
                or subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, env=env, text=True)):
            raise ValueError("Bundle source changed during build")
        # Inspect staging bytes before atomic, non-overwriting local output.
        with tempfile.TemporaryDirectory(prefix=".monitor-bundle-", dir=destination.parent) as staging:
            staged = Path(staging) / destination.name
            write_bundle(staged, worker / "index.js", dashboard, provenance)
            if local_private_update:
                inspect_local_private_update(staged, source_commit, release_tag)
            elif local_beta:
                inspect_local_beta(staged, source_commit, release_tag)
            elif local_alpha:
                inspect_local_alpha(staged, source_commit, release_tag)
            else:
                inspect_release_bundle(staged, source_commit, release_tag)
            os.link(staged, destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("build", "unpack"):
        command = commands.add_parser(name)
        command.add_argument("archive", type=Path)
        command.add_argument("--source-commit", required=True)
        command.add_argument("--release-tag", required=True)
        if name == "unpack":
            command.add_argument("destination", type=Path)
        else:
            command.add_argument("--channel", choices=("stable", "alpha", "beta"), required=True)
    candidate = commands.add_parser("build-local-beta", help="Build candidate-only bytes with local dry-run; never publish")
    candidate.add_argument("archive", type=Path)
    candidate.add_argument("--source-commit", required=True)
    candidate.add_argument("--release-tag", required=True)
    alpha = commands.add_parser("build-local-alpha", help="Build first-Alpha candidate-only bytes; never publish")
    alpha.add_argument("archive", type=Path)
    alpha.add_argument("--source-commit", required=True)
    alpha.add_argument("--release-tag", required=True)
    alpha_inspect = commands.add_parser("inspect-local-alpha", help="Offline first-Alpha candidate identity; no deployment")
    alpha_inspect.add_argument("archive", type=Path)
    alpha_inspect.add_argument("--source-commit", required=True)
    alpha_inspect.add_argument("--release-tag", required=True)
    official = commands.add_parser("inspect-release", help="Offline release identity only; does not extract or deploy")
    official.add_argument("archive", type=Path)
    official.add_argument("--source-commit", required=True)
    official.add_argument("--release-tag", required=True)
    inspect = commands.add_parser("inspect-local-beta", help="Offline candidate identity only; does not extract or deploy")
    inspect.add_argument("archive", type=Path)
    inspect.add_argument("--source-commit", required=True)
    inspect.add_argument("--release-tag", required=True)
    for name in ("build-local-private-update", "inspect-local-private-update"):
        private = commands.add_parser(name, help="Synthetic private-update candidate only; no live eligibility")
        private.add_argument("archive", type=Path)
        private.add_argument("--source-commit", required=True)
        private.add_argument("--release-tag", required=True)
    args = parser.parse_args()
    try:
        if not re.fullmatch("[a-f0-9]{40}", args.source_commit):
            raise ValueError("Expected an exact source commit")
        if args.command == "build-local-private-update":
            build(args.archive, args.source_commit, "alpha", args.release_tag, local_private_update=True)
        elif args.command == "inspect-local-private-update":
            print(json.dumps(inspect_local_private_update(args.archive, args.source_commit, args.release_tag), sort_keys=True))
        elif args.command == "inspect-local-beta":
            print(json.dumps(inspect_local_beta(args.archive, args.source_commit, args.release_tag), sort_keys=True))
        elif args.command == "inspect-local-alpha":
            print(json.dumps(inspect_local_alpha(args.archive, args.source_commit, args.release_tag), sort_keys=True))
        elif args.command == "build-local-alpha":
            build(args.archive, args.source_commit, "alpha", args.release_tag, local_alpha=True)
        elif args.command == "inspect-release":
            print(json.dumps(inspect_release_bundle(args.archive, args.source_commit, args.release_tag), sort_keys=True))
        elif args.command == "build-local-beta":
            build(args.archive, args.source_commit, "beta", args.release_tag, local_beta=True)
        elif args.command == "unpack":
            unpack(args.archive, args.destination, args.source_commit, args.release_tag)
        else:
            build(args.archive, args.source_commit, args.channel, args.release_tag)
    except (ValueError, OSError, tarfile.TarError, subprocess.SubprocessError) as error:
        print(f"Monitor bundle error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
