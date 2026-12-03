#!/usr/bin/env python3
"""Cache only downloaded APT archives, never installed files or package indexes.

Restored bytes are untrusted. Check each against SHA256 in the runner's
freshly authenticated package indexes before making it available to APT.
A miss or obsolete version falls back to the ordinary package download.
"""
import argparse
import hashlib
import re
import shutil
import subprocess
from pathlib import Path
from urllib.parse import unquote

MAX_BYTES = 128 * 1024 * 1024
ARCHIVES = Path("/var/cache/apt/archives")
NAME = re.compile(r"([a-z0-9][a-z0-9+.-]*)_([A-Za-z0-9.+~:%-]+)_([a-z0-9]+)\.deb")


def valid_archive(path):
    match = NAME.fullmatch(path.name)
    if not match or path.is_symlink() or not path.is_file():
        return False
    size = path.stat().st_size
    if not 0 < size <= MAX_BYTES:
        return False
    package, encoded_version, arch = match.groups()
    version = unquote(encoded_version)
    if not re.fullmatch(r"[0-9][A-Za-z0-9.+~:-]*", version):
        return False
    try:
        result = subprocess.run(
            ["apt-cache", "show", f"{package}:{arch}={version}"],
            text=True, capture_output=True, timeout=15,
        )
    except subprocess.TimeoutExpired:
        return False
    if result.returncode:
        return False
    digest = None
    for paragraph in result.stdout.split("\n\n"):
        fields = dict(line.split(": ", 1) for line in paragraph.splitlines() if ": " in line)
        if (fields.get("Package") != package or fields.get("Version") != version
                or fields.get("Architecture") != arch or fields.get("Size") != str(size)
                or not re.fullmatch(r"[a-f0-9]{64}", fields.get("SHA256", ""))):
            continue
        if digest is None:
            with path.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest == fields["SHA256"]:
            return True
    return False


def archives(directory):
    if directory.is_symlink() or not directory.is_dir():
        return []
    return sorted(path for path in directory.glob("*.deb")
                  if not path.is_symlink() and path.is_file())


def restore(directory):
    candidates = archives(directory)
    if not candidates:
        print("APT archive cache empty; normal installation will download packages.")
        return
    # Never use cached repository metadata or turn off authentication.
    # An optional cache must not turn a mirror problem into a hard CI failure.
    refreshed = subprocess.run(["sudo", "apt-get", "update", "-o", "APT::Update::Error-Mode=any"])
    if refreshed.returncode:
        print("APT refresh unsuccessful; ignoring restored archives.")
        return
    used = 0
    for path in candidates:
        size = path.stat().st_size
        if used + size > MAX_BYTES:
            continue
        if valid_archive(path):
            subprocess.run(["sudo", "install", "-m", "0644", "--", str(path),
                            str(ARCHIVES / path.name)], check=True)
            used += size
        else:
            print("Ignoring stale or invalid cached archive:", path.name)
    print(f"Restored {used} bytes of authenticated APT archives.")


def collect(directory):
    if directory.is_symlink():
        raise ValueError("Unexpected archive cache symlink")
    directory.mkdir(parents=True, exist_ok=True)
    # Drop old versions and keep total storage bounded, even across weekly keys.
    for path in directory.glob("*.deb"):
        if path.is_symlink() or path.is_file():
            path.unlink()
    used = 0
    for path in archives(ARCHIVES):
        size = path.stat().st_size
        if used + size <= MAX_BYTES and valid_archive(path):
            shutil.copyfile(path, directory / path.name)
            used += size
    print(f"Collected {used} bytes of authenticated APT archives.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("restore", "collect"))
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    if args.mode == "restore":
        restore(args.directory)
    else:
        collect(args.directory)


if __name__ == "__main__":
    main()
