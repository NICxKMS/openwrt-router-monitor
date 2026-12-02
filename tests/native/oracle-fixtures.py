"""Materialize only the pinned historical inputs of three native comparators.

The current native executable and current comparison scripts remain under test.
No checkout, network fetch, or fallback to mutable working-tree oracle files.
"""
import hashlib
import os
from pathlib import Path
import subprocess
import sys

REVISION = "8fd39e844895ba526ff31f48627887def52efa5e"
LIB = "openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry/"
FIXTURES = "tests/router/fixtures/qualcomm/"
# Exact Git blob and SHA-256 of each historical source.
PINS = {
    LIB + "cpu.awk": ("af8cc54f4430875873edd36148643fa0b23c7197", "3d9cee0034c9abcd42936231db9a85475df285d2c32ef1ef7e2ad02580fbacbe"),
    LIB + "edma-snapshot.awk": ("fb5d788a6d0a2a45fc560b88e572fd9e15918e59", "c83ec7c1cdbc19870aaa7843f5555315473435deff920c9e875c4335bc871700"),
    LIB + "memory-detail.awk": ("de1db2cb2cb67e5184634721fc7e3100eb70e465", "8fa63cb5d426fc7de4fb362a774f04a7bbece634cf7b4eabee4e0091d26ae86f"),
    LIB + "memory.awk": ("dd00254a350f8a0e164477a2e3289b191fbb102c", "f7714b4e8f6631c824cf2806eb8cdcce76783e0440817a83d3867d1cad284c50"),
    LIB + "ppe-snapshot.awk": ("18a03ee92af02fe9eec2d0ac18da31481c227d44", "a3f2a2b841ba30cc88f0fea5bff000f6555ddc4c0f25dc1325550ea64538542a"),
    FIXTURES + "edma.txt": ("c7590ded9de78e3149d6e4cf860cfdd1f3dc90f0", "08203a438abc99ea4f6720cea90583132fa0667a19a23bee703552ef81f3f08e"),
    FIXTURES + "ppe.txt": ("274f9f35320c9c79b4b4d7bb0541d4205539f20c", "e84b246dc81e4168160b9b6a1d8eb6401b44b473624b764bd08165638463226a"),
}


def git(repo, *args):
    env = dict(os.environ, GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")
    return subprocess.check_output(
        ["git", "--no-replace-objects", *args], cwd=repo, env=env,
        stderr=subprocess.PIPE, timeout=10,
    )


def materialize(repo, destination):
    """Destination must not exist; caller owns its private parent directory."""
    destination = Path(destination)
    if destination.exists() or destination.is_symlink():
        raise ValueError("oracle destination must be new")
    inputs = {}
    # Validate all sources before publishing any fixture files.
    for path, (blob, digest) in PINS.items():
        if git(repo, "rev-parse", "--verify", REVISION + ":" + path).decode().strip() != blob:
            raise ValueError("historical oracle blob mismatch: " + path)
        data = git(repo, "cat-file", "blob", blob)
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("historical oracle digest mismatch: " + path)
        inputs[path] = data
    destination.mkdir(mode=0o700)
    for path, data in inputs.items():
        target = destination / path
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as f:
            f.write(data)
        if hashlib.sha256(target.read_bytes()).hexdigest() != PINS[path][1]:
            raise ValueError("materialized oracle digest mismatch: " + path)
    return len(inputs)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("Usage: oracle-fixtures.py REPOSITORY NEW_FIXTURE_DIRECTORY")
    try:
        count = materialize(Path(sys.argv[1]), Path(sys.argv[2]))
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        sys.exit("Historical oracle unavailable or invalid; require pinned Git history: " + str(exc))
    print(f"PASS {count} pinned historical native comparator inputs")
