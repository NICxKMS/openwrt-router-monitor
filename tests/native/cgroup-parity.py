#!/usr/bin/env python3
"""Fail-closed native host/AArch64 cgroup fixture comparison.

Three dynamic monotonic timestamps originate from independent executions.
Exactly those three fields are normalized *only* in the last of four
source-shaped fixtures. All other fields retain strict JSON value/type
equality; the first three observations must remain byte-for-byte identical.
"""
from __future__ import annotations

import json
import math
import sys
from decimal import Decimal
from pathlib import Path
from typing import Any

ROW_COUNT = 4
MAX_BYTES = 1024 * 1024
MAX_SOURCE_MS = 9007199254740991  # V2 protocol safe integer


class ParityFailure(Exception):
    """A real host/target measurement difference or invalid fixture."""


def unique_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    value: dict[str, Any] = {}
    for key, item in pairs:
        if key in value:
            raise ValueError("duplicate JSON key")
        value[key] = item
    return value


def refuse_constant(value: str) -> None:
    raise ValueError("invalid JSON number")


def parse(row: bytes) -> dict[str, Any]:
    try:
        obj = json.loads(row.decode("utf-8", "strict"), object_pairs_hook=unique_pairs,
                         parse_constant=refuse_constant)
        if not isinstance(obj, dict):
            raise ValueError("invalid observation shape")
        return obj
    except (UnicodeError, ValueError, TypeError) as exc:
        raise ParityFailure("invalid_or_duplicate_json") from exc


def normalize_clock(row: dict[str, Any]) -> dict[str, Any]:
    try:
        ms = row.pop("source_ms")
        if type(ms) is not int or not 0 < ms <= MAX_SOURCE_MS:
            raise ValueError("invalid source milliseconds")
        detail = row["detail"]
        if not isinstance(detail, dict):
            raise ValueError("missing detail object")
        for field in ("processes_uptime_s", "service_resources_uptime_s"):
            value = detail.pop(field)
            if type(value) not in (int, float) or not math.isfinite(value):
                raise ValueError("invalid numeric uptime")
            # Decimal avoids masking a real millisecond drift by binary-float
            # rounding (all native fixtures expose exact 3-decimal seconds).
            if Decimal(str(value)) != Decimal(ms) / 1000:
                raise ValueError("uptime is not correlated with source_ms")
        return row
    except (KeyError, ValueError, ArithmeticError, OverflowError) as exc:
        raise ParityFailure("invalid_or_uncorrelated_monotonic_clock") from exc


def compare(host_data: bytes, target_data: bytes) -> None:
    if len(host_data) > MAX_BYTES or len(target_data) > MAX_BYTES:
        raise ParityFailure("oversized_cgroup_fixture")
    host = host_data.splitlines(keepends=True)
    target = target_data.splitlines(keepends=True)
    if len(host) != ROW_COUNT or len(target) != ROW_COUNT:
        raise ParityFailure("unexpected_fixture_count")
    if not all(line.endswith(b"\n") for line in (*host, *target)):
        raise ParityFailure("unterminated_fixture")
    if host[:3] != target[:3]:
        raise ParityFailure("static_observations_not_byte_identical")

    source = normalize_clock(parse(host[3]))
    compiled = normalize_clock(parse(target[3]))
    # Re-serialize strictly, preserving int vs float and null vs zero. Key
    # ordering is not semantic, and only three specific uptime fields vanished.
    def canonical(value: Any) -> str:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                          allow_nan=False)
    if canonical(source) != canonical(compiled):
        raise ParityFailure("nonclock_cgroup_measurement_mismatch")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: cgroup-parity.py host.jsonl target.jsonl", file=sys.stderr)
        return 2
    try:
        a, b = (Path(arg).read_bytes() for arg in argv)
        compare(a, b)
    except (ParityFailure, OSError, ValueError):
        print("FAIL cgroup host/AArch64 source parity (source or nonclock mismatch)", file=sys.stderr)
        return 1
    print("PASS four native cgroup rows: first three raw-byte-identical; fourth exact nonclock values and two uptime fields correlated to source_ms")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
