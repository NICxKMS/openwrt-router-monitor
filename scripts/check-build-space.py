#!/usr/bin/env python3
"""Fail-closed WSL package-only build disk preflight (read-only).

Preserve at least 25 GiB on EVERY filesystem that can receive SDK outputs,
the package export, or mktemp scratch; reserve an additional 2 GiB for the
bounded package-only build. No cleanup, directory creation, or network access.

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
FLOOR_KIB = 25 * GIB // 1024
BUILD_RESERVE_KIB = 2 * GIB // 1024
REQUIRED_FREE_KIB = FLOOR_KIB + BUILD_RESERVE_KIB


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
            f"{label}: only {actual} free; requires at least 27 GiB total "
            "(25 GiB protected floor + 2 GiB package-build reserve). "
            "Do not start an SDK build; review and free ONLY approved disposable "
            "outputs or expand storage. No files were deleted."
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
    print("Package build disk headroom verified (25 GiB floor + 2 GiB build reserve).")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
