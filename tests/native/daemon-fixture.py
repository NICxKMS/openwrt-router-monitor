"""Isolated offline native daemon lifecycle; no network and no live state."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

root = Path(tempfile.mkdtemp(prefix="nicx-daemon.", dir="/dev/shm"))
for name in ("config", "credentials", "proc"):
    (root / name).mkdir(mode=0o700)
proc = root / "proc"
import gzip
(proc / "config.gz").write_bytes(gzip.compress(b"CONFIG_PSI=y\n"))
(root / "usr/lib/nicx-telemetry").mkdir(parents=True)
(root / "usr/lib/nicx-telemetry/version").write_text("2.0.0-fixture\n")
(proc / "boot_id").write_text("11111111-1111-4111-8111-111111111111\n")
(proc / "stat").write_text("cpu 100 0 50 200 0 0 0 0 0 0\ncpu0 100 0 50 200 0 0 0 0 0 0\n")
(proc / "loadavg").write_text("0.25 0.20 0.10 1/20 100\n")
(proc / "meminfo").write_text("MemTotal: 444272 kB\nMemAvailable: 144192 kB\n")
(proc / "temp").write_text("42000\n")
(proc / "nf_conntrack_count").write_text("0\n")
(proc / "nf_conntrack_max").write_text("65536\n")
streams = ("cpu", "memory", "traffic", "pressure", "temperature", "connectivity", "wifi", "sqm", "cake_tins",
           "process_cpu", "process_memory", "conntrack", "routing", "services", "hardware", "filesystem", "agent_health")
def config(enabled=True, sample=10, origin="https://fixture.invalid", active_streams=("cpu", "memory", "temperature", "conntrack", "filesystem", "agent_health"), adaptive=True):
    lines = ["config telemetry 'main'", " option protocol_version '2'", f" option enabled '{int(enabled)}'",
             f" option endpoint '{origin}'", " option device_id '12345678-1234-4123-8123-123456789abc'",
             " option logs_enabled '0'", " option diagnostics_enabled '0'", " option v2_remote_diagnostics '0'",
             f" option v2_memory_sample '{sample}'", f" option adaptive_sampling '{int(adaptive)}'"]
    for stream in streams:
        lines.append(f" option v2_{stream}_enabled '{int(stream in active_streams)}'")
    tmp = root / "config" / "new"
    tmp.write_text("\n".join(lines) + "\n")
    os.replace(tmp, root / "config" / "nicx-telemetry")
status_path = root / "state" / "status.json"
def verify_stopped_queue():
    # The single writer is stopped, so the committed index's immutable
    # item files and cached final status must agree exactly.
    status = json.loads(status_path.read_text())
    assert status["running"] is False
    files = list((root/"state/native-v2/active/spool").glob("i[0-9][0-9]-*"))
    records = [json.loads(f.read_text()) for f in files]
    assert status["queue_record_count"] == len(records)
    expected = (round(status["status_uptime_s"] * 1000) - min(r["source_ms"] for r in records)) if records else None
    assert status["queue_oldest_age_ms"] == expected
    assert status["queue_bytes"] == sum(f.stat().st_blocks * 512 for f in files)

def wait_for(p, predicate):
    end = time.monotonic() + 6
    while time.monotonic() < end:
        assert p.poll() is None, ("premature exit", p.returncode)
        try:
            status = json.loads(status_path.read_text())
            if predicate(status):
                return status
        except FileNotFoundError:
            pass
        time.sleep(.03)
    raise AssertionError(("status deadline", status_path.read_text() if status_path.exists() else "missing"))
def launch():
    return subprocess.Popen([*sys.argv[1:], str(root)], stdin=subprocess.DEVNULL)
p = None
try:
    config()
    p = launch()
    s = wait_for(p, lambda x: x["running"] and x["policy_revision"] == 1)
    producer = s["producer_id"]
    structural=[json.loads(p.read_text()) for p in (root/"state/native-v2/active/spool").glob("i18-*")]
    inventory=next(x["detail"]["payload"] for x in structural if x["detail"]["kind"]=="inventory")
    caps=next(x["detail"]["payload"]["kernel_capabilities"] for x in structural if x["detail"]["kind"]=="capabilities")
    assert inventory["agent_version"]=="2.0.0-fixture" and inventory["kernel_config"]=={"PSI":"y"}
    assert caps["psi"]=={"compiled":"y","state":"interface_unavailable"}
    assert s["native"] and s["state_bytes"] < 2 * 1024 * 1024 and s["last_ack_uptime_ms"] == 0
    assert set(s["applied_policies"])==set(streams) and set(s["collector_attempts"])==set(streams)
    assert s["applied_policies"]["memory"]["sample_s"]==10 and s["last_receipt_encoding"] is None and not s["emergency_protection"]
    assert (root / "state" / "lock" / "pid").exists()
    # Duplicate daemon must refuse shared agent lock.
    duplicate = launch()
    assert duplicate.wait(timeout=5) == 1
    # Replace the credential directory, without creating a network-capable token.
    (root / "credentials").rename(root / "credentials-old")
    (root / "credentials").mkdir(mode=0o700)
    config(sample=15)
    p.send_signal(signal.SIGHUP)
    s=wait_for(p, lambda x: x["policy_revision"] == 2 and x["producer_id"] == producer)
    assert s["applied_policies"]["memory"]["sample_s"]==15
    fds = [os.readlink(fd) for fd in Path(f"/proc/{p.pid}/fd").iterdir()
           if fd.is_symlink()]
    assert str(root / "credentials") in fds
    assert str(root / "credentials-old") not in fds
    config(sample=15, origin="http://invalid.example")
    p.send_signal(signal.SIGHUP)
    wait_for(p, lambda x: x["last_error"] == "configuration_invalid" and x["policy_revision"] == 2)
    config(sample=15, enabled=False)
    p.send_signal(signal.SIGHUP)
    assert p.wait(timeout=5) == 0
    assert not json.loads(status_path.read_text())["running"]
    verify_stopped_queue()
    assert not (root / "state" / "lock" / "pid").exists()
    config(sample=15)
    p = launch()
    s = wait_for(p, lambda x: x["running"] and x["session_gap_uncertain"])
    assert s["producer_id"] == producer and s["policy_revision"] == 2
    p.send_signal(signal.SIGTERM)
    assert p.wait(timeout=5) == 0 and not json.loads(status_path.read_text())["running"]
    # A new endpoint cannot reuse or silently discard the active scope.
    config(sample=15, origin="https://other.invalid")
    p = launch()
    assert p.wait(timeout=5) == 1
    # PSI-based emergency protection works independently of user telemetry
    # switches, and preserves accounting/core while optional work is held.
    # Fresh fixture scope: a recovered scheduler correctly waits for its next slot.
    (root/"state").rename(root/"state-prior")
    (proc/"pressure").mkdir()
    (proc/"pressure"/"memory").write_text("some avg10=30.00 avg60=1.00 avg300=0.00 total=12345\nfull avg10=25.00 avg60=1.00 avg300=0.00 total=1234\n")
    active=("cpu","conntrack","filesystem","process_memory","hardware","agent_health")
    config(sample=15,active_streams=active)
    p=launch()
    s=wait_for(p,lambda x:x["running"] and x["emergency_protection"])
    assert s["pressure_reason"]=="psi" and not s["applied_policies"]["memory"]["enabled"] and not s["applied_policies"]["pressure"]["enabled"]
    time.sleep(.4);p.send_signal(signal.SIGHUP)
    s=wait_for(p,lambda x:x["collector_attempts"]["cpu"] is not None)
    assert s["collector_attempts"]["cpu"]["published"] and s["collector_attempts"]["cpu"]["lag_ms"]>=0 and s["collector_attempts"]["cpu"]["duration_ms"]>=0
    assert all(s["collector_attempts"][name] is None for name in ("filesystem","process_memory","hardware"))
    config(sample=15,active_streams=active,adaptive=False)
    p.send_signal(signal.SIGHUP)
    s=wait_for(p,lambda x:not x["emergency_protection"] and x["pressure_reason"]=="none")
    p.send_signal(signal.SIGTERM)
    assert p.wait(timeout=5)==0
    verify_stopped_queue()
    print("PASS stopped native queue exact count, monotonic age and allocated item pages")
    print("PASS independent PSI safety with memory/pressure streams disabled, withheld optional work, core attempt provenance and opt-out")
    print("PASS native daemon offline status, shared service lock, atomic reload, invalid config, graceful stop, same-producer restart and endpoint fencing")
finally:
    if p is not None and p.poll() is None:
        p.kill()
        p.wait(timeout=5)
    # This root was just created for this fixture.
    import shutil
    shutil.rmtree(root)
