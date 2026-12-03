"""Pinned public firmware trust and authenticated portable apk3 runner tooling."""
import argparse
import hashlib
import os
from pathlib import Path
import stat
import subprocess
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_KEY = ROOT / "scripts/trust/firmware.pub"
FIRMWARE_DER_SHA256 = "e12a38bf0b1c1b3238e7e1d5798b5765c88ab10e0c153c428ad2aadb0094d28b"
FIRMWARE_PEM_SHA256 = "61cefccbed48410fdff2fb4c3cad40e03676439b17ac9058ae71c6ec614b5420"
APK_URL = "https://dl-cdn.alpinelinux.org/alpine/v3.23/main/x86_64/apk-tools-static-3.0.11-r0.apk"
APK_ARCHIVE_SHA256 = "2f09bd13af3e6c215ec26c4520b38c33013a5700a0e99a6d6625f9a1a3722a8e"
APK_BINARY_SHA256 = "3bb57d8c3b8bdbc135a60c412cdee5ce29a3b2fe325b24f1a6d7849d675edbfe"
MAX_ARCHIVE = 4 * 1024 * 1024
MAX_BINARY = 8 * 1024 * 1024


def require_digest(path, expected, limit):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
        raise ValueError("Invalid pinned release trust input")
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != expected:
            raise ValueError("Pinned release trust digest mismatch")
    return path


def official_inputs(apk):
    return (require_digest(apk, APK_BINARY_SHA256, MAX_BINARY),
            require_digest(PUBLIC_KEY, FIRMWARE_PEM_SHA256, 16384),
            FIRMWARE_DER_SHA256)


def require_public_key(public_key):
    """Compare the operator-supplied public key before any trusted signing."""
    info = public_key.lstat()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 16384:
        raise ValueError("Invalid firmware public key")
    der = subprocess.check_output(
        ["openssl", "pkey", "-pubin", "-in", str(public_key), "-outform", "DER"],
        stderr=subprocess.DEVNULL, timeout=15)
    if hashlib.sha256(der).hexdigest() != FIRMWARE_DER_SHA256:
        raise ValueError("Supplied public key is not the approved firmware key")


def extract_tool(archive, output):
    """Verify archive before parsing, and exact executable before writing it."""
    require_digest(archive, APK_ARCHIVE_SHA256, MAX_ARCHIVE)
    with tarfile.open(archive, "r:gz", ignore_zeros=True) as package:
        members = [m for m in package if m.name == "sbin/apk.static"]
        if len(members) != 1 or not members[0].isfile() or not 0 < members[0].size <= MAX_BINARY:
            raise ValueError("Unexpected pinned apk3 archive member")
        data = package.extractfile(members[0]).read(MAX_BINARY + 1)
    if hashlib.sha256(data).hexdigest() != APK_BINARY_SHA256:
        raise ValueError("Pinned apk3 executable digest mismatch")
    # Exclusive creation; do not overwrite an existing path or follow symlinks.
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o700)
    with os.fdopen(fd, "wb") as stream:
        stream.write(data)
    return require_digest(output, APK_BINARY_SHA256, MAX_BINARY)


def install_tool(output):
    with tempfile.TemporaryDirectory(prefix="nicx-apk-tool-") as scratch:
        archive = Path(scratch) / "tool.apk"
        with urllib.request.urlopen(APK_URL, timeout=30) as response:
            data = response.read(MAX_ARCHIVE + 1)
        if len(data) > MAX_ARCHIVE:
            raise ValueError("Oversized pinned apk3 archive")
        archive.write_bytes(data)
        extract_tool(archive, output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, nargs="?")
    parser.add_argument("--check-public-key", type=Path)
    parser.add_argument("--archive", type=Path, help="Use independently downloaded pinned archive")
    args = parser.parse_args()
    if args.check_public_key is not None:
        if args.archive is not None or args.output is not None:
            parser.error("Public-key check is a separate operation")
        require_public_key(args.check_public_key)
    elif args.output is None:
        parser.error("Expected a new apk3 output path")
    elif args.archive is None:
        install_tool(args.output)
    else:
        extract_tool(args.archive, args.output)
