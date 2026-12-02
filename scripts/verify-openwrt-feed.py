#!/usr/bin/env python3
"""Check independent signed monitor APKs against an exact local firmware feed."""
import argparse
import hashlib
import os
import stat
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


def metadata(binary, package):
    result = subprocess.check_output([str(binary), "adbdump", str(package)], text=True)
    return dict(re.findall(r"^  (name|version|arch): (.+)$", result, re.M))


NATIVE_BINARIES = ("nicx-daemon", "nicx-capture", "nicx-http")


def validate_elf(report, name):
    """Check the actual stripped ELF, not just APK architecture metadata."""
    def has(pattern):
        return re.search(pattern, report, re.M) is not None
    if not (has(r"^\s*Class:\s+ELF64\s*$")
            and has(r"^\s*Data:.*little endian\s*$")
            and has(r"^\s*Machine:\s+AArch64\s*$")
            and has(r"^\s*Type:\s+DYN\b")
            and has(r"^\s*\[Requesting program interpreter: /lib/ld-musl-aarch64\.so\.1\]\s*$")
            and has(r"^\s*GNU_RELRO\s+")
            and has(r"^\s*GNU_STACK\s+(?:0x[0-9a-fA-F]+\s+){5}RW\s+0x[0-9a-fA-F]+\s*$")
            and has(r"\(FLAGS_1\)\s+Flags:.*\bPIE\b")
            and (has(r"\(BIND_NOW\)") or has(r"\(FLAGS(?:_1)?\).*\b(?:NOW|BIND_NOW)\b"))):
        raise ValueError(f"Native executable has incorrect ABI or hardening: {name}")
    if has(r"\((?:RPATH|RUNPATH|TEXTREL)\)") or has(r"\(FLAGS\).*\bTEXTREL\b"):
        raise ValueError(f"Unexpected runtime search path or text relocation: {name}")
    needed = re.findall(r"\(NEEDED\)\s+Shared library: \[([^\]\n]+)\]", report)
    if not needed or len(needed) != len(set(needed)) or any(
            not re.fullmatch(r"lib[A-Za-z0-9_+.-]+\.so(?:\.[A-Za-z0-9_+.-]+)?", lib)
            for lib in needed):
        raise ValueError(f"Missing or unsafe dynamic dependencies: {name}")
    return needed


def inspect_native_package(binary, keys, package, destination):
    destination.mkdir()
    subprocess.run([str(binary), "--network=no", "--keys-dir", str(keys), "extract",
                    "--no-chown", "--destination", str(destination), str(package)], check=True)
    directory = destination / "usr/lib/nicx-telemetry"
    # Never follow a package-provided symlink outside the private extraction root.
    for part in (destination / "usr", destination / "usr/lib", directory):
        if not stat.S_ISDIR(part.lstat().st_mode):
            raise ValueError("Native executable directory is not a regular directory")
    for name in NATIVE_BINARIES:
        path = directory / name
        mode = path.lstat().st_mode
        if not stat.S_ISREG(mode) or not mode & stat.S_IXUSR or mode & (stat.S_ISUID | stat.S_ISGID):
            raise ValueError(f"Native executable missing or unsafe mode: {name}")
        report = subprocess.check_output(["readelf", "-W", "-h", "-l", "-d", str(path)],
                                         text=True, env={**os.environ, "LC_ALL": "C"})
        needed = validate_elf(report, name)
        print(f"Native ELF verified: {name}; NEEDED {', '.join(needed)}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apk-bin", type=Path, required=True)
    parser.add_argument("--feed", type=Path, required=True, help="Verified extracted firmware packages.adb")
    parser.add_argument("--firmware-key", type=Path, required=True)
    parser.add_argument("--installed-root", type=Path, help="Extracted firmware root with APK installed database and world; simulate against the installed base as well")
    parser.add_argument("--installed-base-only", action="store_true", help="Validate an existing installation, not a fresh dependency closure; requires --installed-root")
    parser.add_argument("--legacy-rollback", action="store_true", help="Explicitly verify an original V1 noarch rollback pair; not native V2 acceptance")
    parser.add_argument("--stat-supplement", type=Path, nargs=2, metavar=("COREUTILS_APK", "STAT_APK"),
                        help="Explicit firmware-key-signed coreutils and coreutils-stat pair for a fresh feed missing stat; does not change installed-base simulation")
    parser.add_argument("--test-monitor-key", type=Path, help="Different SDK test key; never use this result as router trust evidence")
    parser.add_argument("packages", type=Path, nargs=2, help="The independently built agent and LuCI APKs")
    args = parser.parse_args()
    if args.installed_base_only and not args.installed_root:
        parser.error("--installed-base-only requires --installed-root")
    if args.stat_supplement and args.installed_base_only:
        parser.error("--stat-supplement requires a fresh dependency closure")
    binary, feed, key = (p.resolve(strict=True) for p in (args.apk_bin, args.feed, args.firmware_key))
    packages = [p.resolve(strict=True) for p in args.packages]
    supplement = [p.resolve(strict=True) for p in (args.stat_supplement or [])]
    with tempfile.TemporaryDirectory(prefix="nicx-feed-verification-") as temporary:
        root, keys = (Path(temporary, name) for name in ("root", "keys"))
        root.mkdir()
        keys.mkdir()
        shutil.copyfile(key, keys / "firmware.pem")
        # The canonical feed must authenticate with the firmware key alone,
        # before any separate test key is added to the package trust set.
        subprocess.run([str(binary), "--keys-dir", str(keys), "verify", str(feed)], check=True)
        if supplement:
            # Supplemental dependencies must authenticate with the firmware
            # key alone. A monitor test key must never expand dependency trust.
            subprocess.run([str(binary), "--keys-dir", str(keys), "verify", *map(str, supplement)], check=True)
            supplemental_info = [metadata(binary, package) for package in supplement]
            if ({x.get("name") for x in supplemental_info} != {"coreutils", "coreutils-stat"}
                    or len({x.get("version") for x in supplemental_info}) != 1
                    or not all(x.get("version") and x.get("arch") == "aarch64_cortex-a53" for x in supplemental_info)):
                parser.error("Expected matching firmware-key-signed target coreutils and coreutils-stat APKs")
            print("SUPPLEMENTED FRESH CLOSURE: original feed alone is not sufficient.", flush=True)
            for package in supplement:
                with package.open("rb") as source:
                    digest = hashlib.file_digest(source, "sha256").hexdigest()
                print(f"Supplemental APK SHA256 {digest}  {package.name}", flush=True)
        if args.test_monitor_key:
            shutil.copyfile(args.test_monitor_key, keys / "monitor-test.pem")
            print("TEST ONLY: separate package and firmware keys; this does not prove router trust.", flush=True)
        subprocess.run([str(binary), "--keys-dir", str(keys), "verify", *map(str, packages)], check=True)
        info = [metadata(binary, package) for package in packages]
        agent_arch = "noarch" if args.legacy_rollback else "aarch64_cortex-a53"
        major = "1." if args.legacy_rollback else "2."
        if ({x.get("name") for x in info} != {"nicx-telemetry", "luci-app-nicx-telemetry"}
                or (not args.legacy_rollback and len({x.get("version") for x in info}) != 1)
                or not all(x.get("version", "").startswith(major) for x in info)
                or not all(x.get("arch") == (agent_arch if x.get("name") == "nicx-telemetry" else "noarch") for x in info)):
            parser.error("Expected matching V1 noarch rollback pair" if args.legacy_rollback else
                         "Expected matching V2 target agent and noarch LuCI APK pair")
        if args.legacy_rollback:
            print("LEGACY ROLLBACK ONLY: this does not establish native V2 acceptance.", flush=True)
        else:
            agent = next(package for package, meta in zip(packages, info) if meta["name"] == "nicx-telemetry")
            try:
                inspect_native_package(binary, keys, agent, Path(temporary, "native-package"))
            except (ValueError, OSError) as error:
                parser.error(str(error))
        base = [str(binary), "--root", str(root), "--usermode", "--no-cache", "--network=no",
                "--repositories-file", "/dev/null", "--keys-dir", str(keys), "--arch", "aarch64_cortex-a53"]
        if not args.installed_base_only:
            subprocess.run([*base, "--initdb", "add"], check=True)
            # The local files are intentionally outside the firmware feed. This
            # permits local packages but does not bypass signature verification.
            command = [*base, "-X", feed.as_uri(), "add", "--force-non-repository"]
            subprocess.run([*command, "--simulate", *map(str, supplement + packages)], check=True)
            subprocess.run([*command, "--scripts=no", "--commit-hooks=no", *map(str, supplement + packages)], check=True)
            print("Signed dependency closure installed in an isolated temporary root; no router modified.", flush=True)
        if args.installed_root:
            installed = args.installed_root.resolve(strict=True)
            # Only the solver's installed database and world constraints are
            # copied. Never execute target package hooks or alter an image.
            base_root = Path(temporary, "installed-base")
            for relative in ("lib/apk/db/installed", "etc/apk/world"):
                source = installed / relative
                if not source.is_file() or source.is_symlink():
                    parser.error(f"Missing regular installed-base file: {relative}")
                target = base_root / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
            base_args = [str(base_root) if item == str(root) else item for item in base]
            subprocess.run([*base_args, "-X", feed.as_uri(), "add", "--force-non-repository",
                            "--simulate", *map(str, packages)], check=True)
            print("Installed-base dependency simulation passed; no target scripts executed.", flush=True)
            if args.installed_base_only:
                print("Existing installation only: fresh dependency closure was not tested.", flush=True)


if __name__ == "__main__":
    main()
