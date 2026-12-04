#!/usr/bin/env python3
"""Read-only first Alpha source/CI gate. Not signing or activation authorization."""
import argparse
import json
import re
import subprocess
import sys

from release_source import verify_local_alpha_source, _verify_exact_source
from release_version import ReleaseVersion

REPO = "NICxKMS/openwrt-router-monitor"
BRANCH = "beta-integration/v2"
TAG = "v2.0.0-alpha.1"
REQUIRED_JOBS = {
    "application", "historical-database", "router (management)",
    "router (v2-lifecycle)", "router (v2-remaining)", "native (core)",
    "native (runtime)", "postgres", "browser (desktop)", "browser (mobile)",
    "historical-dashboard (desktop, test:historical:dashboard:all)",
    "historical-dashboard (mobile, test:historical:browser)", "luci-browser",
    "Required repository checks",
}


def check_ci(commit, run, job_list):
    if (run.get("head_sha") != commit or run.get("head_branch") != BRANCH
            or run.get("event") != "push" or run.get("status") != "completed"
            or run.get("conclusion") != "success"
            or run.get("path") != ".github/workflows/ci.yml"
            or run.get("repository", {}).get("full_name") != REPO):
        raise ValueError("Alpha requires successful exact integration push CI")
    jobs = job_list.get("jobs")
    if (not isinstance(jobs, list) or len(jobs) != len(REQUIRED_JOBS)
            or job_list.get("total_count") != len(REQUIRED_JOBS)
            or {job.get("name") for job in jobs} != REQUIRED_JOBS
            or any(job.get("head_sha") != commit or job.get("status") != "completed"
                   or job.get("conclusion") != "success" for job in jobs)):
        raise ValueError("Alpha requires every exact repository execution job and aggregate gate")


def remote_head():
    return subprocess.check_output(
        ["git", "ls-remote", "--exit-code", "https://github.com/" + REPO + ".git",
         "refs/heads/" + BRANCH], text=True, timeout=30).split()


def qualify(commit, run_id, tag=TAG):
    if not re.fullmatch(r"[a-f0-9]{40}", commit) or not re.fullmatch(r"[1-9][0-9]{0,19}", run_id):
        raise ValueError("Expected exact source SHA and CI run ID")
    if tag == TAG:
        identity = verify_local_alpha_source(commit, TAG)
    else:
        ReleaseVersion.parse(tag).require_private_alpha_update()
        identity = _verify_exact_source(commit)
    expected = [commit, "refs/heads/" + BRANCH]
    if remote_head() != expected:
        raise ValueError("Alpha requires the exact current integration tip")
    endpoint = f"repos/{REPO}/actions/runs/{run_id}"
    def read(path):
        return json.loads(subprocess.check_output(["gh", "api", path], timeout=30))
    run = read(endpoint)
    if str(run.get("id")) != run_id:
        raise ValueError("CI run identity mismatch")
    attempt = run.get("run_attempt")
    if type(attempt) is not int or attempt < 1:
        raise ValueError("CI attempt identity missing")
    check_ci(commit, run, read(endpoint + f"/attempts/{attempt}/jobs?per_page=100"))
    if remote_head() != expected:
        raise ValueError("Integration tip changed during Alpha qualification")
    return {"scope": "source and CI only; no signing or activation authorization",
            "release_tag": tag, "source_branch": BRANCH, "source_commit": commit,
            "ci_run": run_id, "ci_attempt": attempt, "schema_sha256": identity["schema_sha256"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--ci-run", required=True)
    parser.add_argument("--release-tag", default=TAG)
    args = parser.parse_args()
    try:
        print(json.dumps(qualify(args.source_commit, args.ci_run, args.release_tag), sort_keys=True))
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        print("Alpha source/CI qualification failed: " + type(error).__name__, file=sys.stderr)
        sys.exit(1)
