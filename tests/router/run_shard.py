#!/usr/bin/env python3
"""Run one complete, disjoint router fixture partition.

The five slow V2 lifecycle cases are separated using elapsed times observed
in CI. New cases always belong to the regular partition of their module.
The unpartitioned pnpm test:router command remains unchanged.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import subprocess
import sys
from pathlib import Path
import unittest

SHARDS = ("management", "v2-lifecycle", "v2-remaining")
# Approximately 40 seconds combined in the PR #25 warm-cache run.
SLOW_V2_CASES = frozenset({
    "test_real_reader_releases_inherited_lock_after_main_sigkill",
    "test_abnormal_logread_exit_releases_lock_and_marks_unknown_occurrences",
    "test_real_main_loop_rate_limit_pinned_queue_and_slow_recovery",
    "test_real_main_loop_poison_wrong_fence_and_quota_receipt_replay",
    "test_real_main_loop_lost_receipt_restart_replays_without_duplicate_bytes",
})


def cases(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from cases(item)
        else:
            yield item


def partitions(suite):
    groups = {name: [] for name in SHARDS}
    seen = set()
    slow = set()
    for test in cases(suite):
        identity = test.id()
        if identity in seen:
            raise ValueError(f"Duplicate router test: {identity}")
        seen.add(identity)
        if identity.startswith("test_v2_agent.V2Agent."):
            method = identity.rsplit(".", 1)[-1]
            if method in SLOW_V2_CASES:
                slow.add(method)
                groups["v2-lifecycle"].append(test)
            else:
                groups["v2-remaining"].append(test)
        else:
            groups["management"].append(test)
    if slow != SLOW_V2_CASES:
        raise ValueError(f"Missing pinned partition cases: {SLOW_V2_CASES - slow}")
    if not all(groups.values()):
        raise ValueError("Empty router test partition")
    return groups


def split_cases(identities, workers):
    # Round-robin across the deterministic discovery order, not a selection.
    return [identities[i::workers] for i in range(min(workers, len(identities)))]


def run_cases(identities):
    return subprocess.run(
        [sys.executable, "-m", "unittest", "-v", "--durations", "20", *identities],
        cwd=Path(__file__).resolve().parent,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("shard", choices=SHARDS)
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--workers", type=int, choices=range(1, 5), default=1)
    args = parser.parse_args()
    loader = unittest.TestLoader()
    suite = loader.discover(str(Path(__file__).resolve().parent))
    if loader.errors:
        parser.error("\n".join(loader.errors))
    selected = partitions(suite)[args.shard]
    if args.list:
        for test in selected:
            print(test.id())
        return 0
    if args.workers == 1:
        runner = unittest.TextTestRunner(verbosity=2, durations=20)
        return 0 if runner.run(unittest.TestSuite(selected)).wasSuccessful() else 1
    groups = split_cases([test.id() for test in selected], args.workers)
    print(f"Running {len(selected)} router tests across {len(groups)} independent workers", flush=True)
    failed = False
    with ThreadPoolExecutor(max_workers=len(groups)) as pool:
        futures = {pool.submit(run_cases, group): i for i, group in enumerate(groups, 1)}
        for future in as_completed(futures):
            result = future.result()
            print(f"Router worker {futures[future]} (exit {result.returncode})", flush=True)
            print(result.stdout, end="", flush=True)
            failed |= result.returncode != 0
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
