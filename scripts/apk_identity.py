"""Shared offline APK identity and payload verification; no signing or deployment."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile

from schema_identity import ROOT

MAX_ARTIFACT = 96 * 1024 * 1024


def regular(path, limit):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
        raise ValueError("Invalid local candidate file")
    return path


NATIVE_STATIC = {
    "etc/config/nicx-telemetry": 0o644,
    "etc/hotplug.d/ntp/90-nicx-telemetry": 0o644,
    "etc/init.d/nicx-telemetry": 0o755,
    "lib/upgrade/keep.d/nicx-telemetry": 0o644,
    "usr/lib/nicx-telemetry/common.sh": 0o644,
    "usr/lib/nicx-telemetry/channel.sh": 0o644,
    "usr/libexec/rpcd/nicx.telemetry": 0o755,
}
NATIVE_BINARIES = {
    "usr/lib/nicx-telemetry/" + name: 0o755
    for name in ("nicx-daemon", "nicx-capture", "nicx-http")
}
LUCI_STATIC = {
    "www/luci-static/resources/nicx-telemetry.css": 0o644,
    "www/luci-static/resources/view/nicx-telemetry.js": 0o644,
    "usr/share/luci/menu.d/luci-app-nicx-telemetry.json": 0o644,
    "usr/share/rpcd/acl.d/luci-app-nicx-telemetry.json": 0o644,
}

# These are real public APK directory entries, not just scratch-file modes.
# Firmware-native LuCI copies parent metadata; a 0700 signed directory can
# hide a 0644 JS/CSS/menu/ACL asset from non-root uhttpd or rpcd. Exclude
# lib/apk metadata and the native private credential directory deliberately.
LUCI_PUBLIC_DIRS = frozenset(
    str(parent) for name in LUCI_STATIC for parent in Path(name).parents
    if str(parent) != ".")


def check_payload(root, package, commit, version):
    """Check an already signature-verified, privately extracted APK.
    Compare shipped static files to immutable source, not working-tree files.
    This is not ELF/ABI, dependency, installation or runtime qualification.
    """
    if package == "nicx-telemetry":
        static = NATIVE_STATIC
        prefix = "openwrt/nicx-telemetry/files/"
        modes = {**static, **NATIVE_BINARIES,
                 "usr/lib/nicx-telemetry/version": 0o644}
        # These are actual OpenWrt APK payload files, not apk installed DB output.
        # Verified by offline apk-tools 3.0.11 extraction of both signed fixtures.
        metadata = {"lib/apk/packages/nicx-telemetry." + name: 0o644
                    for name in ("list", "conffiles", "conffiles_static")}
    elif package == "luci-app-nicx-telemetry":
        static = LUCI_STATIC
        prefix = "openwrt/luci-app-nicx-telemetry/"
        modes = dict(static)
        metadata = {"lib/apk/packages/luci-app-nicx-telemetry.list": 0o644}
    else:
        raise ValueError("Unexpected local candidate package")
    expected = {**modes, **metadata}
    seen = set()
    allowed_dirs = {str(parent) for name in expected for parent in Path(name).parents
                    if str(parent) != "."}
    if package == "nicx-telemetry":
        allowed_dirs.add("etc/nicx-telemetry")
    if not stat.S_ISDIR(root.lstat().st_mode):
        raise ValueError("Invalid local candidate payload root")
    for current, dirs, files in os.walk(root, followlinks=False):
        here = Path(current)
        for name in dirs:
            path = here / name
            if (not stat.S_ISDIR(path.lstat().st_mode)
                    or str(path.relative_to(root)) not in allowed_dirs):
                raise ValueError("Unexpected local candidate payload directory")
            if str(path.relative_to(root)) == "etc/nicx-telemetry" and stat.S_IMODE(path.lstat().st_mode) != 0o700:
                raise ValueError("Unsafe local candidate credential directory mode")
            if (package == "luci-app-nicx-telemetry"
                    and str(path.relative_to(root)) in LUCI_PUBLIC_DIRS
                    and stat.S_IMODE(path.lstat().st_mode) != 0o755):
                raise ValueError("Unsafe local candidate public LuCI directory mode")
        for name in files:
            path = here / name
            rel = str(path.relative_to(root))
            info = path.lstat()
            if (rel not in expected or rel in seen or not stat.S_ISREG(info.st_mode)
                    or stat.S_IMODE(info.st_mode) != expected[rel]
                    or not 0 < info.st_size <= MAX_ARTIFACT or info.st_nlink != 1):
                raise ValueError("Unexpected or unsafe local candidate payload")
            seen.add(rel)
            if rel in static:
                source = prefix + ("htdocs/" + rel[4:] if package != "nicx-telemetry"
                                   and rel.startswith("www/") else "root/" + rel
                                   if package != "nicx-telemetry" else rel)
                data = subprocess.check_output(
                    ["git", "--no-replace-objects", "show", commit + ":" + source],
                    cwd=ROOT, stderr=subprocess.DEVNULL, timeout=15)
                if path.read_bytes() != data:
                    raise ValueError("Local candidate static payload differs from source")
            elif rel == "usr/lib/nicx-telemetry/version" and path.read_bytes() != (version + "\n").encode("ascii"):
                raise ValueError("Local candidate payload version mismatch")
    if seen != set(expected):
        raise ValueError("Incomplete local candidate payload")
    # OpenWrt's reviewed lifecycle hooks consume these files. Verify their
    # contents as well as their names and modes, against the payload itself.
    base = root / "lib/apk/packages" / package
    listing = "".join("/" + name + "\n" for name in sorted(modes)).encode()
    if base.with_suffix(".list").read_bytes() != listing:
        raise ValueError("Unexpected APK file-list metadata")
    if package == "nicx-telemetry":
        conffile = "/etc/config/nicx-telemetry"
        digest = hashlib.sha256((root / conffile.lstrip("/")).read_bytes()).hexdigest()
        if base.with_suffix(".conffiles").read_bytes() != (conffile + "\n").encode() or \
                base.with_suffix(".conffiles_static").read_bytes() != (conffile + " " + digest + "\n").encode():
            raise ValueError("Unexpected APK configuration metadata")

    if package == "nicx-telemetry" and not (root / "etc/nicx-telemetry").is_dir():
        raise ValueError("Missing local candidate credential directory")


def check_luci_pair_dependency(report, version):
    """Require the signed LuCI package to depend on exactly its native version."""
    sections = re.findall(r"^  depends: # ([0-9]+) items\n((?:    - [^\n]+\n)+)", report, re.M)
    if len(sections) != 1:
        raise ValueError("Expected one APK dependency section")
    count, rows = sections[0]
    dependencies = [line.removeprefix("    - ") for line in rows.splitlines()]
    native = [dep for dep in dependencies if re.match(r"^nicx-telemetry(?:[<>=~]|$)", dep)]
    if len(dependencies) != int(count) or native != ["nicx-telemetry=" + version]:
        raise ValueError("LuCI requires the exact matching native APK version")


def check_maintainer_scripts(report, package):
    """Exact reviewed OpenWrt package-pack.mk and LuCI lifecycle templates.

    No arbitrary script or trigger is accepted. An intentional SDK template
    update requires a new source review of the expected script bodies.
    """
    if package not in ("nicx-telemetry", "luci-app-nicx-telemetry"):
        raise ValueError("Unexpected package lifecycle identity")
    if re.search(r"^\s*triggers:", report, re.M):
        raise ValueError("Unexpected APK trigger metadata")
    header = [
        '[ -s ${IPKG_INSTROOT}/lib/functions.sh ] || exit 0',
        '. ${IPKG_INSTROOT}/lib/functions.sh',
        'export root="${IPKG_INSTROOT}"',
        f'export pkgname="{package}"',
    ]
    install = ['[ "${IPKG_NO_SCRIPT}" = "1" ] && exit 0',
               *header, "add_group_and_user", "default_postinst"]
    if package == "luci-app-nicx-telemetry":
        install += ['[ -n "${IPKG_INSTROOT}" ] || { rm -f /tmp/luci-indexcache.*',
                    "\trm -rf /tmp/luci-modulecache/",
                    "\t/etc/init.d/rpcd reload 2>/dev/null", "\texit 0", "}"]
    expected = ["scripts:"]
    for key, body in (("post-install", install), ("pre-deinstall", [*header, "default_prerm"]),
                      ("post-upgrade", ["export PKG_UPGRADE=1", *install])):
        expected += [f"  {key}: |", "    #!/bin/sh", *("    " + line for line in body)]
    sections = re.findall(r"^scripts:\n(?:[ \t][^\n]*\n)*", report, re.M)
    if sections != ["\n".join(expected) + "\n"]:
        raise ValueError("APK lifecycle hooks differ from reviewed SDK templates")


def verify_apk_pair(directory, packages, apk, public_key, fingerprint, source_commit=None):
    """Verify two APKs under an independently supplied public key. Caller establishes trust."""
    apk = apk.resolve(strict=True)
    regular(public_key, 16384)
    env = {name: os.environ[name] for name in
           ("PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ") if name in os.environ}
    with tempfile.TemporaryDirectory(prefix="nicx-apk-verify-") as work:
        scratch = Path(work)
        keys = scratch / "keys"
        keys.mkdir()
        key = keys / "monitor-public.pem"
        shutil.copyfile(public_key, key)
        der = subprocess.check_output(
            ["openssl", "pkey", "-pubin", "-in", str(key), "-outform", "DER"],
            env=env, stderr=subprocess.DEVNULL, timeout=15)
        if hashlib.sha256(der).hexdigest() != fingerprint:
            raise ValueError("Local candidate signing fingerprint mismatch")
        paths = [str(directory / name) for name in packages]
        subprocess.run(
            [str(apk), "--network=no", "--keys-dir", str(keys), "verify", *paths],
            check=True, env=env, capture_output=True, timeout=30)
        for name, expected in packages.items():
            report = subprocess.check_output(
                [str(apk), "--network=no", "adbdump", str(directory / name)],
                text=True, env=env, stderr=subprocess.DEVNULL, timeout=30)
            fields = re.findall(r"^  (name|version|arch): (.+)$", report, re.M)
            if len(fields) != 3 or dict(fields) != expected:
                raise ValueError("Local candidate APK name, version or architecture mismatch")
            if expected["name"] == "luci-app-nicx-telemetry":
                check_luci_pair_dependency(report, expected["version"])
            if source_commit is not None:
                check_maintainer_scripts(report, expected["name"])
                root = scratch / ("payload-" + expected["name"])
                root.mkdir()
                subprocess.run([str(apk), "--network=no", "--keys-dir", str(keys),
                                "extract", "--no-chown", "--destination", str(root),
                                str(directory / name)], check=True, env=env,
                               capture_output=True, timeout=30)
                check_payload(root, expected["name"], source_commit, expected["version"])
