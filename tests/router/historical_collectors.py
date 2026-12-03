"""Pinned historical AWK reference inputs; never installed by the V2 package."""
import hashlib
import os
from pathlib import Path
import subprocess

REVISION = "6af0490758eff5f786550f6dbb7bdbb3aa001006"
PREFIX = "openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry/"
PINS = {
    "cake-tins.awk": "a953dc1fa790b1527a1a4f89afe056e9cef618ef7a46d020f2e440bdd59404fb",
    "conntrack.awk": "b0391d1fc8f1a755de1609c83ee5ed2c12a224de32db17d470e89e9d4b429d7b",
    "cpu.awk": "3d9cee0034c9abcd42936231db9a85475df285d2c32ef1ef7e2ad02580fbacbe",
    "edma-snapshot.awk": "c83ec7c1cdbc19870aaa7843f5555315473435deff920c9e875c4335bc871700",
    "irq-detail.awk": "54ac002daa6eb463c14cec43159d42214fd98011b9bd13634db96e9508e25ad8",
    "logs.awk": "3e6ba5132d1d4f3899f648fadb0a3c4cc6e92781591add4b6a3ef1230278c9ec",
    "memory-activity.awk": "3d2f053cb9907c173250f159e57f647298d9faece8c450aeca69168ec4feb675",
    "memory-detail.awk": "8fa63cb5d426fc7de4fb362a774f04a7bbece634cf7b4eabee4e0091d26ae86f",
    "memory.awk": "f7714b4e8f6631c824cf2806eb8cdcce76783e0440817a83d3867d1cad284c50",
    "network.awk": "3347f28725f3ef38c5c6288cceace6ebcbd0882691ae28481e1dfdb25e6e608c",
    "package-dependencies.awk": "6c47cfb3b122ac3787065e36dadc2461239b93f8653ba3f210cad7fbafab89c3",
    "parent-usage.awk": "bb74149561299b8cfa81d2bcc792c6a8b372082b0e071da20d11f4d6c94fc58a",
    "ping-summary.awk": "7e6e9e8219805873a8cf817243581f61ffce446b80715e8d19f805f7982a4f6d",
    "ppe-snapshot.awk": "e4cc1ac3bd846078fb576f8c35fd924ae0908efd79b95510eabd053a748ada83",
    "process-cpu.awk": "c027a84ff6ad2081d0176bfa5f33bff7efefaba0ae8ea887cdd3cda5f5da8229",
    "process-memory.awk": "3a64a33390cdbbba583229cc53fcf15c0c2631f5cb3c1f8a265a35ef7d65f83e",
    "qdisc-detail.awk": "c07abf3f430f3b1f1460b04d7099f84e7e4224c0b21854c25d6f457eb4ba1bf0",
    "service-resources.awk": "31590a39ed8ff107bb47841c85fb7fd2bd6a67d9be9d6db91cf15539fadf7bbe",
    "softnet.awk": "d86d7ab531dcf0b34e97d8e21c293619a43cb5007ea537f74da7b8e110a688f8",
    "sparse-admission.awk": "b3932ce17a44dc618449b89a7b46b7d96db0053436c7e183fa3658a42a19168d",
    "sqm-config.awk": "af1cd36955ca2a2e5134b9cd994a7ceb04a6f6eb62a72229c02ad07f3ce081dc",
    "wg-handshakes.awk": "d4c41f66c88163e8f1624635a5c67fd0dc73f0d9e7f9b104467079f7f3e708fe",
    "wifi-client-interval.awk": "8b7274a9251c95f881913abbceed8598ae5c78ee1d9f8e42736c0e706e870490",
    "wifi-stations.awk": "003cb94a3fefe126556ecdc702230270b0bc90c7906df370578e3b70b020b047",
    "wifi-survey.awk": "ad8687cdd8c24731edb2c310f2c021c2fb0caeb8d4395f072d1a87bf5e7369ef",
}


# Complete reference library for explicitly historical shell tests.
LIBRARY_PINS = {
    **PINS,
    "agent-v2.sh": "feab7da2c7632aa6b8ee8504a73d7f0ec1e694a9d9e96d75ad6922e9ded42894",
    "agent.sh": "21ffd8983f0da5bb29d85ab5acf539be579649cda684cee3fe73b9ecc0bf90cf",
    "batch-select.awk": "6fa9db562cf4f48c1fa62536188257130dbb323af22af61d92daa55af3fabbba",
    "collectors.sh": "63d41e3b40e8f2943ddbe19e186f71d1611270b4235db7ce15306aae7a2ab8de",
    "common.sh": "940f7c006f37f903828f213de75e76d4c77eedd12b3badc2e24f4bd3ceb4705b",
    "link-errors.awk": "46882f9e70850311a792721fe9192826c710adc30374d18cdf4bf4a7daa7e982",
    "qualcomm-snapshot.sh": "d5829eefbcc18c96d8e594949f4c44112dc75b41aa65c8775006b98228a2b23a",
    "queue-evict.awk": "4c8d829d5b60bba384ac36398613e6e976e8ed08638781148d05154902af77c9",
    "routing-status.sh": "47b241da19b3bc51b3e5a9dd750a836ac066f2465d1a047f9b4804f028acf4bd",
    "system-detail.sh": "14dce341842d445b0e8fdfcd640fccc2f8e973b86b259f1316e4bde9c84a8bb1",
    "v2-batch-select.awk": "0e4508daa5c1289a574f1c1a92c916c6835915880a8d8c18e2a571f4d882e68f",
    "v2-coverage.awk": "52a6305635e7ee66078af56fe1c528b370ceb08189b2a5c2723fb1eaf832239d",
    "v2-queue-evict.awk": "c0bf2dcf66b700c09c7744992f994e7386e80dc1b6173a921da472f964e7f875",
    "v2-streams.tsv": "f1562d48dea817cbfe84e963c499c5d52b88810bf346b977e544bd12250f14e5",
}


def materialize(repo, destination, pins=PINS):
    """Read only explicit historical paths, verify all before writing."""
    env = dict(os.environ, GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")
    sources = {}
    for name, digest in pins.items():
        try:
            data = subprocess.check_output(
                ["git", "--no-replace-objects", "show", REVISION + ":" + PREFIX + name],
                cwd=repo, env=env, timeout=10, stderr=subprocess.PIPE,
            )
        except subprocess.CalledProcessError as error:
            raise ValueError(
                f"Historical fixture {REVISION}:{name} unavailable; use a full Git checkout "
                "with the preserved integration history (see benchmarks/README.md)."
            ) from error
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("historical collector digest mismatch: " + name)
        sources[name] = data
    destination = Path(destination)
    destination.mkdir(mode=0o700)
    for name, data in sources.items():
        with (destination / name).open("xb") as out:
            out.write(data)
    return destination


def materialize_library(repo, destination):
    """Materialize the complete historical reference library, not shipped files."""
    return materialize(repo, destination, LIBRARY_PINS)


def materialize_snapshot_rpc(repo, destination):
    """Old snapshot RPC for historical fixtures only, never installed."""
    env = dict(os.environ, GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")
    data = subprocess.check_output(
        ["git", "--no-replace-objects", "show",
         REVISION + ":openwrt/nicx-telemetry/files/usr/libexec/rpcd/nicx.telemetry"],
        cwd=repo, env=env, timeout=10,
    )
    if hashlib.sha256(data).hexdigest() != "b54546a28a0b663bfadf994ab1f868e629b17ed9f7137d219c38fbe203dcb28b":
        raise ValueError("historical snapshot RPC digest mismatch")
    with Path(destination).open("xb") as out:
        out.write(data)
    return Path(destination)
