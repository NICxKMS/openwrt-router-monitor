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
    parser.add_argument("--test-monitor-key", type=Path, help="Different SDK test key; never use this result as router trust evidence")
    parser.add_argument("packages", type=Path, nargs=2, help="The independently built agent and LuCI APKs")
    args = parser.parse_args()
    binary, feed, key = (p.resolve(strict=True) for p in (args.apk_bin, args.feed, args.firmware_key))
    packages = [p.resolve(strict=True) for p in args.packages]
    with tempfile.TemporaryDirectory(prefix="nicx-feed-verification-") as temporary:
        root, keys = (Path(temporary, name) for name in ("root", "keys"))
        root.mkdir()
        keys.mkdir()
        shutil.copyfile(key, keys / "firmware.pem")
        if args.test_monitor_key:
            shutil.copyfile(args.test_monitor_key, keys / "monitor-test.pem")
            print("TEST ONLY: separate package and firmware keys; this does not prove router trust.", flush=True)
        subprocess.run([str(binary), "--keys-dir", str(keys), "verify", *map(str, packages)], check=True)
        info = [metadata(binary, package) for package in packages]
        if ({x.get("name") for x in info} != {"nicx-telemetry", "luci-app-nicx-telemetry"}
                or len({x.get("version") for x in info}) != 1
                or not all(x.get("version") and x.get("arch") == "noarch" for x in info)):
            parser.error("Expected the matching noarch monitor APK pair")
        base = [str(binary), "--root", str(root), "--usermode", "--no-cache",
                "--repositories-file", "/dev/null", "--keys-dir", str(keys), "--arch", "aarch64_cortex-a53"]
        subprocess.run([*base, "--initdb", "add"], check=True)
        # The local files are intentionally outside the firmware feed. This
        # permits local packages but does not bypass signature verification.
        command = [*base, "-X", feed.as_uri(), "add", "--force-non-repository"]
        subprocess.run([*command, "--simulate", *map(str, packages)], check=True)
        subprocess.run([*command, "--scripts=no", "--commit-hooks=no", *map(str, packages)], check=True)
        print("Signed dependency closure installed in an isolated temporary root; no router modified.")


if __name__ == "__main__":
    main()
