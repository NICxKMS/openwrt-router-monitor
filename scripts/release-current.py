"""Reject reruns of an older published version within the same release channel."""
import json
import sys
from release_version import ReleaseVersion


def key(version):
    return (*map(int, version.version.split(".")), {"alpha": 0, "beta": 1, "stable": 2}[version.channel], int(version.alpha or version.beta or 0))


def check(tag, releases):
    chosen = ReleaseVersion.parse(tag)
    found = False
    for item in releases:
        if item["draft"]:
            continue
        try:
            version = ReleaseVersion.parse(item["tag_name"])
        except ValueError:
            continue
        if item["prerelease"] != (version.environment == "beta"):
            raise ValueError("Published release flag disagrees with its tag")
        if version.environment == chosen.environment:
            found |= item["tag_name"] == tag
            if key(version) > key(chosen):
                raise ValueError("Release superseded; publish a new version instead of rerunning an older one")
    if not found:
        raise ValueError("Selected release no longer published")


if __name__ == "__main__":
    # gh api --paginate emits adjacent JSON arrays.
    content = sys.stdin.read()
    decoder = json.JSONDecoder()
    rows = []
    while content.strip():
        data, end = decoder.raw_decode(content.lstrip())
        rows.extend(data)
        content = content.lstrip()[end:]
    check(sys.argv[1], rows)
