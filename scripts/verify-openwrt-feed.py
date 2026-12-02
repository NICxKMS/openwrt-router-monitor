#!/usr/bin/env python3
"""Check independent signed monitor APKs against an exact local firmware feed."""
import argparse
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


def metadata(binary, package):
    result = subprocess.check_output([str(binary), "adbdump", str(package)], text=True)
    return dict(re.findall(r"^  (name|version|arch): (.+)$", result, re.M))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apk-bin", type=Path, required=True)
    parser.add_argument("--feed", type=Path, required=True, help="Verified extracted firmware packages.adb")
    parser.add_argument("--firmware-key", type=Path, required=True)
    parser.add_argument("--installed-root", type=Path, help="Extracted firmware root with APK installed database and world; simulate against the installed base as well")
    parser.add_argument("--installed-base-only", action="store_true", help="Validate an existing installation, not a fresh dependency closure; requires --installed-root")
    parser.add_argument("--legacy-rollback", action="store_true", help="Explicitly verify an original V1 noarch rollback pair; not native V2 acceptance")
    parser.add_argument("--test-monitor-key", type=Path, help="Different SDK test key; never use this result as router trust evidence")
    parser.add_argument("packages", type=Path, nargs=2, help="The independently built agent and LuCI APKs")
    args = parser.parse_args()
    if args.installed_base_only and not args.installed_root:
        parser.error("--installed-base-only requires --installed-root")
    binary, feed, key = (p.resolve(strict=True) for p in (args.apk_bin, args.feed, args.firmware_key))
    packages = [p.resolve(strict=True) for p in args.packages]
    with tempfile.TemporaryDirectory(prefix="nicx-feed-verification-") as temporary:
        root, keys = (Path(temporary, name) for name in ("root", "keys"))
        root.mkdir()
        keys.mkdir()
        shutil.copyfile(key, keys / "firmware.pem")
        # The canonical feed must authenticate with the firmware key alone,
        # before any separate test key is added to the package trust set.
        subprocess.run([str(binary), "--keys-dir", str(keys), "verify", str(feed)], check=True)
        if args.test_monitor_key:
            shutil.copyfile(args.test_monitor_key, keys / "monitor-test.pem")
            print("TEST ONLY: separate package and firmware keys; this does not prove router trust.", flush=True)
        subprocess.run([str(binary), "--keys-dir", str(keys), "verify", *map(str, packages)], check=True)
        info = [metadata(binary, package) for package in packages]
        agent_arch = "noarch" if args.legacy_rollback else "aarch64_cortex-a53"
        major = "1." if args.legacy_rollback else "2."
        if ({x.get("name") for x in info} != {"nicx-telemetry", "luci-app-nicx-telemetry"}
                or len({x.get("version") for x in info}) != 1
                or not all(x.get("version", "").startswith(major) for x in info)
                or not all(x.get("arch") == (agent_arch if x.get("name") == "nicx-telemetry" else "noarch") for x in info)):
            parser.error("Expected matching V1 noarch rollback pair" if args.legacy_rollback else
                         "Expected matching V2 target agent and noarch LuCI APK pair")
        if args.legacy_rollback:
            print("LEGACY ROLLBACK ONLY: this does not establish native V2 acceptance.", flush=True)
        base = [str(binary), "--root", str(root), "--usermode", "--no-cache", "--network=no",
                "--repositories-file", "/dev/null", "--keys-dir", str(keys), "--arch", "aarch64_cortex-a53"]
        if not args.installed_base_only:
            subprocess.run([*base, "--initdb", "add"], check=True)
            # The local files are intentionally outside the firmware feed. This
            # permits local packages but does not bypass signature verification.
            command = [*base, "-X", feed.as_uri(), "add", "--force-non-repository"]
            subprocess.run([*command, "--simulate", *map(str, packages)], check=True)
            subprocess.run([*command, "--scripts=no", "--commit-hooks=no", *map(str, packages)], check=True)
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
