#!/usr/bin/env python3
"""Fail-closed WSL package-only build disk preflight (read-only).

A compatible prepared SDK only compiles two small userspace APKs; it does
NOT build firmware. For each affected filesystem, preserve the firmware live
reserve (1536 MiB), plus 512 MiB of package scratch, and 8192 free inodes.
The historical generic 25/27 GiB guard was an advisory whole-image estimate
and is disproportionate to this warm package-only task. Never disable checks,
clean caches or modify filesystem state to pass. No network access.

The guard repeats immediately before each make clean/compile. This is a
conservative starting/step reserve, not a guarantee against unbounded writes
inside one external tool call. Keep SDK outputs small and monitor disk usage.
"""
from __future__ import annotations

import os
from pathlib import Path
import re
import subprocess
import sys

GIB = 1024 * 1024 * 1024
FLOOR_KIB = 1536 * 1024  # firmware docs/building.md live reserve (MiB)
BUILD_RESERVE_KIB = 512 * 1024  # warm two-package scratch (MiB)
REQUIRED_FREE_KIB = FLOOR_KIB + BUILD_RESERVE_KIB
REQUIRED_FREE_INODES = 8192


class SpaceGuardError(RuntimeError):
    """Refuse a package build when measured headroom cannot be trusted."""


def parse_df_available_kib(output: str) -> int:
    lines = [line for line in output.splitlines() if line.strip()]
    if len(lines) != 2 or "1024-blocks" not in lines[0] or "Available" not in lines[0]:
        raise SpaceGuardError("malformed or ambiguous df -Pk output")
    fields = lines[1].split(maxsplit=5)
    if len(fields) != 6 or re.fullmatch(r"[0-9]+%", fields[4]) is None:
        raise SpaceGuardError("malformed df -Pk capacity or mount fields")
    if any(re.fullmatch(r"[0-9]+", fields[index]) is None for index in (1, 2, 3)):
        raise SpaceGuardError("noninteger or negative df -Pk block count")
    total, used, available = (int(fields[index]) for index in (1, 2, 3))
    if total <= 0 or used > total or available > total or used + available > total:
        raise SpaceGuardError("inconsistent df -Pk block counts")
    return available


def parse_df_available_inodes(output: str) -> int:
    lines = [line for line in output.splitlines() if line.strip()]
    if len(lines) != 2 or "Inodes" not in lines[0] or "IFree" not in lines[0]:
        raise SpaceGuardError("malformed or ambiguous df -Pi output")
    fields = lines[1].split(maxsplit=5)
    if len(fields) != 6 or re.fullmatch(r"[0-9]+%", fields[4]) is None:
        raise SpaceGuardError("malformed df -Pi inode fields")
    if any(re.fullmatch(r"[0-9]+", fields[index]) is None for index in (1, 2, 3)):
        raise SpaceGuardError("noninteger or negative df -Pi inode count")
    total, used, free = (int(fields[index]) for index in (1, 2, 3))
    if total <= 0 or used > total or free > total or used + free > total:
        raise SpaceGuardError("inconsistent df -Pi inode counts")
    return free


def df_available_inodes(path: Path) -> int:
    try:
        result = subprocess.run(
            ["df", "-Pi", "--", str(path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=True,
            timeout=10,
            env={**os.environ, "LC_ALL": "C"},
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise SpaceGuardError("unable to verify filesystem free inodes with df -Pi") from error
    return parse_df_available_inodes(result.stdout)


def df_available_kib(path: Path) -> int:
    try:
        result = subprocess.run(
            ["df", "-Pk", "--", str(path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=True,
            timeout=10,
            env={**os.environ, "LC_ALL": "C"},
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise SpaceGuardError("unable to verify filesystem free blocks with df -Pk") from error
    return parse_df_available_kib(result.stdout)


def nearest_existing(path: str | Path) -> Path:
    candidate = Path(path).resolve(strict=False)
    while not candidate.exists():
        if candidate.is_symlink() or candidate.parent == candidate:
            raise SpaceGuardError("build target has no resolvable existing directory")
        candidate = candidate.parent
    if not candidate.is_dir():
        raise SpaceGuardError("build target resolves to a nondirectory ancestor")
    return candidate


def check_available_kib(free_kib: int, label: str) -> None:
    if type(free_kib) is not int or free_kib < REQUIRED_FREE_KIB:
        actual = "unavailable" if type(free_kib) is not int else f"{free_kib / 1048576:.3f} GiB"
        raise SpaceGuardError(
            f"{label}: only {actual} free; requires at least 2 GiB "
            "(1536 MiB firmware live reserve + 512 MiB warm APK scratch). "
            "Stop the build and review storage; no files were deleted."
        )


def check_available_inodes(free: int, label: str) -> None:
    if type(free) is not int or free < REQUIRED_FREE_INODES:
        actual = "unavailable" if type(free) is not int else str(free)
        raise SpaceGuardError(
            f"{label}: only {actual} free inodes; warm package build needs "
            f"at least {REQUIRED_FREE_INODES}. No cleanup performed."
        )


def validate_paths(areas: list[tuple[str, str | Path]]) -> None:
    seen_devices: set[int] = set()
    for label, raw_path in areas:
        ancestor = nearest_existing(raw_path)
        try:
            device = os.stat(ancestor).st_dev
        except OSError as error:
            raise SpaceGuardError(f"{label}: cannot establish destination filesystem") from error
        if device in seen_devices:
            continue
        seen_devices.add(device)
        try:
            blocks = df_available_kib(ancestor)
        except SpaceGuardError as error:
            raise SpaceGuardError(f"{label}: {error}; no build or cleanup permitted") from error
        check_available_kib(blocks, label)
        try:
            free_inodes = df_available_inodes(ancestor)
        except SpaceGuardError as error:
            raise SpaceGuardError(f"{label}: {error}; no build or cleanup permitted") from error
        check_available_inodes(free_inodes, label)


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("Usage: check-build-space.py PREPARED_SDK OUTPUT_DIRECTORY", file=sys.stderr)
        return 2
    try:
        validate_paths([
            ("SDK", argv[0]),
            ("output", argv[1]),
            ("temporary", os.environ.get("TMPDIR") or "/tmp"),
        ])
    except SpaceGuardError as error:
        print(f"Package build REFUSED: {error}", file=sys.stderr)
        return 1
    print("Warm package disk/inode headroom verified (1536 MiB live reserve + 512 MiB scratch + 8192 inodes).")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
