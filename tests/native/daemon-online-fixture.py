"""Real native daemon + verified loopback HTTPS; lost ACK and SIGKILL replay.

Usage: daemon-online-fixture.py [--rotate | --faults | --saturation [--withdraw]] <daemon command...>
       --http <helper command...> [--source-capture <capture command...>]
The helper must be compiled with NV_HTTP_FIXTURE. No real tokens or network.
Saturation is an opt-in local test using a fixture-only boot clock offset
for historically valid seeded records on a freshly booted host. It aligns to a real slow
collector deadline (up to 60 seconds) and uses synthetic typed rich/log
replies by default. Optional --source-capture uses the real process-memory
helper against 256 synthetic proc task directories while retaining the
synthetic log feed. The fixture is not a live router or full cgroup/package
graph workload. Set NICX_FIXTURE_CA to a
verified CA bundle to append the local test CA without replacing trust.
Host process PSS/RSS are sampled, and QEMU samples include the emulator.

"""
import sys
import gzip
import http.server
import json
import os
from pathlib import Path
import shlex
import signal
import ssl
import subprocess
import tempfile
import threading
import time

saturation = "--saturation" in sys.argv
withdrawal = "--withdraw" in sys.argv
rotation = "--rotate" in sys.argv
faults = "--faults" in sys.argv
if faults:
    sys.argv.remove("--faults")
    assert not saturation and not withdrawal and not rotation
if rotation:
    sys.argv.remove("--rotate")
    assert not saturation and not withdrawal
if saturation:
    sys.argv.remove("--saturation")
    os.environ["NICX_FIXTURE_BOOT_OFFSET"]="1"
if withdrawal:
    sys.argv.remove("--withdraw")
    assert saturation
source_capture = []
if "--source-capture" in sys.argv:
    split = sys.argv.index("--source-capture")
    source_capture = sys.argv[split + 1:]
    assert saturation and source_capture and not withdrawal
    del sys.argv[split:]
split = sys.argv.index("--http")
daemon_command, http_command = sys.argv[1:split], sys.argv[split + 1:]
assert daemon_command and http_command
DEVICE = "12345678-1234-4123-8123-123456789abc"
BOOT = "11111111-1111-4111-8111-111111111111"
CHALLENGE = "44444444-4444-4444-8444-444444444444"
STREAMS = ("cpu", "memory", "traffic", "pressure", "temperature", "connectivity",
           "wifi", "sqm", "cake_tins", "process_cpu", "process_memory", "conntrack",
           "routing", "services", "hardware", "filesystem", "agent_health")
TOKEN = "nxd_" + "a" * 64
REPLACEMENT = "nxd_" + "b" * 64

with tempfile.TemporaryDirectory(prefix="nicx-online.", dir="/dev/shm") as folder:
    root = Path(folder)
    for name in ("config", "credentials", "proc"):
        (root / name).mkdir(mode=0o700)
    proc = root / "proc"
    (proc / "boot_id").write_text(BOOT + "\n")
    (proc / "stat").write_text("cpu 100 0 50 200 0 0 0 0 0 0\ncpu0 100 0 50 200 0 0 0 0 0 0\n")
    (proc / "loadavg").write_text("0.25 0.20 0.10 1/20 100\n")
    (proc / "meminfo").write_text("MemTotal: 444272 kB\nMemAvailable: 144192 kB\n")
    (proc / "temp").write_text("42000\n")
    if source_capture:
        # Real production parser input, with maximum retained task count,
        # safe long names, independently measured RSS/PSS/USS and start IDs.
        for i in range(256):
            pid = i + 10000
            task = proc / str(pid)
            task.mkdir()
            name = f"fixture-{i:03d}-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
            fields = ["S"] + ["0"] * 19
            fields[1] = "1"
            fields[11] = "10"
            fields[12] = "5"
            fields[19] = str(i + 100)
            (task/"stat").write_text(f"{pid} ({name}) " + " ".join(fields) + "\n")
            (task/"status").write_text(f"Name:\t{name}\nPid:\t{pid}\nPPid:\t1\nVmRSS:\t{1000+i} kB\n")
            (task/"smaps_rollup").write_text("Pss: 500 kB\nPss_Anon: 400 kB\nPss_File: 90 kB\nPss_Shmem: 10 kB\nPrivate_Clean: 20 kB\nPrivate_Dirty: 300 kB\nSwapPss: 0 kB\nPrivate_Hugetlb: 0 kB\nSwap: 0 kB\n")
    lines = ["config telemetry 'main'", " option protocol_version '2'", " option enabled '1'",
             " option endpoint 'https://fixture.invalid'", f" option device_id '{DEVICE}'",
             " option logs_enabled '0'", " option diagnostics_enabled '0'",
             " option v2_remote_diagnostics '0'", " option adaptive_sampling '0'"]
    if saturation:
        lines[5] = " option logs_enabled '1'"
        lines.append(" option v2_process_memory_sample '60'")
    active = ("cpu", "memory", "process_memory") if saturation else ("cpu", "memory")
    lines.extend(f" option v2_{name}_enabled '{int(name in active)}'" for name in STREAMS)
    (root / "config/nicx-telemetry").write_text("\n".join(lines) + "\n")
    token = root / "credentials/token"
    token.touch(mode=0o600)
    token.write_text(TOKEN + "\nhttps://fixture.invalid\n" + DEVICE + "\n")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-sha256",
                    "-nodes", "-days", "2", "-subj", "/CN=fixture.invalid",
                    "-addext", "subjectAltName=DNS:fixture.invalid", "-keyout",
                    str(root / "key.pem"), "-out", str(root / "cert.pem")],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    committed, release, replayed = (threading.Event() for _ in range(3))
    accepted = {}
    batches = {}
    errors = []
    first = []
    retries = []
    registrations = set()
    recovered = []
    consent_off = threading.Event()
    public_after_withdrawal = threading.Event()
    revoked = threading.Event()
    rejected = threading.Event()
    registration_limited = threading.Event()
    telemetry_limited = threading.Event()
    limited_body = []
    challenge_requests = []
    fault_requests = []
    lock = threading.Lock()

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_args):
            pass

        def reply(self, data, status=200, retry=None):
            raw = json.dumps(data, separators=(",", ":")).encode()
            self.send_response(status)
            if retry is not None:
                self.send_header("Retry-After", str(retry))
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(raw)

        def do_POST(self):
            try:
                auth = self.headers["Authorization"]
                assert auth in ("Bearer " + TOKEN, "Bearer " + REPLACEMENT)
                length = int(self.headers["Content-Length"])
                assert 0 < length <= 80000
                raw = self.rfile.read(length)
                if self.headers["Content-Type"] == "application/gzip":
                    raw = gzip.decompress(raw)
                assert len(raw) <= 80000
                data = json.loads(raw)
                assert data["device_id"] == DEVICE and data["boot_id"] == BOOT
                assert data["schema_version"] == 2
                producer = data["producer_id"]
                route = self.path
                if revoked.is_set() and auth == "Bearer " + TOKEN:
                    self.reply({"error": "invalid_device_credential"}, 403)
                    rejected.set()
                    return
                assert auth == "Bearer " + (REPLACEMENT if revoked.is_set() else TOKEN)
                if route == "/api/v2/registration-challenge":
                    challenge_requests.append(producer)
                    if faults and not registration_limited.is_set():
                        self.reply({"error":"registration_daily_quota"},429,retry=60)
                        registration_limited.set()
                        return
                    return self.reply({"challenge": CHALLENGE})
                if route == "/api/v2/register":
                    assert data["challenge"] == CHALLENGE
                    registrations.add((producer, auth))
                    return self.reply({"schema_version": 2, "active": True, "producer_key": "123"})
                assert (producer, auth) in registrations
                bid = data["batch_id"]
                if route == "/api/v2/recover-batch":
                    assert withdrawal and consent_off.is_set()
                    assert set(data) == {"schema_version", "device_id", "boot_id", "producer_id", "batch_id"}
                    with lock:
                        assert first and bid == first[0][1] and bid in batches
                        receipt = batches[bid][1]
                        recovered.append(bid)
                    self.reply(receipt)
                    replayed.set()
                    return
                assert route == "/api/v2/telemetry"
                if faults:
                    fault_requests.append(raw)
                    if not telemetry_limited.is_set():
                        limited_body.append(raw)
                        self.reply({"error":"rate_limited"},429,retry=60)
                        telemetry_limited.set()
                        return
                    if not first:
                        assert raw == limited_body[0], "quota retry changed pending envelope"
                if consent_off.is_set():
                    assert first and bid != first[0][1], "withdrawn pending was retransmitted"
                    assert all(i["stream"] not in ("logs", "critical", "diagnostics") for i in data["items"])
                    if data["items"]:
                        public_after_withdrawal.set()
                with lock:
                    previous = batches.get(bid)
                    if previous is not None:
                        assert previous[0] == raw
                        receipt = previous[1]
                    else:
                        items = []
                        for item in data["items"]:
                            key = (producer, item["stream"], item["seq"])
                            assert key not in accepted, ("duplicate identity under new batch", key)
                            accepted[key] = item
                            items.append({"stream": item["stream"], "seq": item["seq"], "status": "stored"})
                        receipt = {"schema_version": 2, "device_id": DEVICE,
                                   "batch_id": bid, "items": items}
                        batches[bid] = (raw, receipt)
                    # Only lose a nonempty committed receipt. This models an
                    # atomic server commit followed by a lost response.
                    lose = not first and bool(data["items"])
                    if lose:
                        first.append((producer, bid, raw, len(data["items"])))
                        committed.set()
                    elif first and bid == first[0][1]:
                        retries.append(raw)
                if lose:
                    if faults:
                        # Commit the exact batch but return a mismatched
                        # receipt. The client must not retire anything.
                        return self.reply({**receipt,"batch_id":"55555555-5555-4555-8555-555555555555"})
                    assert release.wait(20), "fixture did not release lost response"
                    self.close_connection = True
                    return
                self.reply(receipt)
                if first and bid == first[0][1]:
                    replayed.set()
            except (BrokenPipeError, ConnectionResetError):
                self.close_connection = True
            except Exception as exc:
                errors.append(repr(exc))
                self.close_connection = True

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(root / "cert.pem", root / "key.pem")
    server.socket = context.wrap_socket(server.socket, server_side=True)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    # Executables cannot be launched from noexec /dev/shm. Use an isolated
    # private wrapper on the normal test filesystem; data stays in tmpfs.
    with tempfile.TemporaryDirectory(prefix="nicx-online-helper.") as helper_dir:
        helper = Path(helper_dir) / "http"
        ca = root / "cert.pem"
        if os.environ.get("NICX_FIXTURE_CA"):
            full = root / "full-ca.pem"
            full.write_bytes(Path(os.environ["NICX_FIXTURE_CA"]).read_bytes() + ca.read_bytes())
            ca = full
        command = [*http_command, str(ca),
                   f"fixture.invalid:443:127.0.0.1:{server.server_port}"]
        helper.write_text("#!/bin/sh\nexec " + shlex.join(command) + "\n")
        helper.chmod(0o700)
        state = root / "state"
        pending = state / "native-v2/active/spool/pending-body"
        status = state / "status.json"
        p = None
        capture = Path(helper_dir) / "capture"
        source_done = root / "source-capture.done"
        if source_capture:
            # No additional body buffering: real child stdout is the
            # daemon's existing bounded pipe. Record successful exit only.
            capture.write_text("#!/bin/sh\nif [ \"$1\" = process-memory ]; then\n"
                + shlex.join(source_capture) + ' "$@" || exit $?\n'
                + "touch " + shlex.quote(str(source_done)) + "\nexit $?\nfi\n"
                + "exec " + shlex.join(daemon_command) + ' "$@"\n')
        else:
            capture.write_text("#!/bin/sh\nexec " + shlex.join(daemon_command) + ' "$@"\n')
        capture.chmod(0o700)
        if source_capture:
            # Exact same private proc fixtures and production executable.
            # Verify the whole native reply and serializer outside the timed
            # run; never introduce a tee/body buffer into the daemon path.
            typed = subprocess.check_output([*source_capture,"process-memory",str(proc),"pss",
                                             "/no-fixture-bus","/no-fixture-apk"])
            wire = json.loads(subprocess.check_output([*daemon_command,"--inspect-memory-reply"],input=typed))
            accounting = wire["detail"]["process_accounting"]
            assert accounting["scanned"] == accounting["observed"] == accounting["pss_measured"] == 256
            assert accounting["rss_kb"] == sum(1000+i for i in range(256))
            assert accounting["measured_pss_kb"] == 128000
            print("SOURCE_PREFLIGHT",json.dumps({"typed_bytes":len(typed),"accounting":accounting},sort_keys=True),flush=True)
            del typed, wire
        if saturation:
            subprocess.run([*daemon_command, "--seed", str(root)], check=True)
            seeded = pending.read_bytes()
            assert len(json.loads(seeded)["items"]) >= 16
        peak = {"rss_kib": 0, "pss_kib": 0, "tmpfs_bytes": 0, "processes": 0}
        overlap = False
        source_overlap = False
        overlap_sample = None
        def sample():
            # PSS/RSS are host kernel process values. For qemu these include
            # emulator overhead and must never be presented as router PSS.
            global overlap, source_overlap, overlap_sample
            todo = [p.pid]
            rss = pss = 0
            roles = set()
            seen = set()
            while todo:
                pid = todo.pop()
                if pid in seen:
                    continue
                seen.add(pid)
                proc = Path(f"/proc/{pid}")
                try:
                    todo.extend(map(int, (proc / f"task/{pid}/children").read_text().split()))
                    cmd = (proc / "cmdline").read_bytes().split(b"\0")
                    if b"process-memory" in cmd:
                        roles.add("rich")
                        if source_capture and os.fsencode(source_capture[-1]) in cmd:
                            roles.add("source")
                    if b"log-feed" in cmd:
                        roles.add("log")
                    if any(b"http-helper" in x for x in cmd):
                        roles.add("https")
                    for line in (proc / "smaps_rollup").read_text().splitlines():
                        if line.startswith("Rss:"):
                            rss += int(line.split()[1])
                        if line.startswith("Pss:"):
                            pss += int(line.split()[1])
                except (OSError, ValueError, ProcessLookupError):
                    continue
            allocated = 0
            for f in state.rglob("*"):
                try:
                    allocated += f.stat().st_blocks * 512
                except FileNotFoundError:
                    pass
            for key, value in (("rss_kib", rss), ("pss_kib", pss),
                               ("tmpfs_bytes", allocated), ("processes", len(seen))):
                peak[key] = max(peak[key], value)
            if committed.is_set() and not release.is_set() and {"rich", "log", "https"} <= roles:
                overlap = True
                if not source_capture:
                    (root / "proc" / "https-overlap-ready").touch()
                if "source" in roles:
                    source_overlap = True
                    candidate = {"rss_kib":rss,"pss_kib":pss,"tmpfs_bytes":allocated,"processes":len(seen),"roles":sorted(roles)}
                    if overlap_sample is None or candidate["pss_kib"] > overlap_sample["pss_kib"]:
                        overlap_sample = candidate

        def launch():
            extra = [str(capture)] if saturation else []
            return subprocess.Popen([*daemon_command, str(root), str(helper), *extra],
                                    stdin=subprocess.DEVNULL)

        def until(predicate, seconds=25):
            end = time.monotonic() + seconds
            while time.monotonic() < end:
                assert p.poll() is None, ("daemon exited", p.returncode)
                assert not errors, errors
                if saturation:
                    sample()
                if predicate():
                    return
                time.sleep(.005 if source_capture else .025)
            raise AssertionError(("fixture deadline", first, len(retries), errors))

        try:
            if saturation:
                # Recovery does not repeat the currently open slot. Start
                # shortly before the next real 60-second slow-stream slot.
                phase = time.clock_gettime(time.CLOCK_BOOTTIME) % 60
                time.sleep((56.0 - phase) % 60)
            p = launch()
            if faults:
                until(registration_limited.is_set, 30)
                until(lambda: status.exists() and json.loads(status.read_text()).get("last_error") == "registration_daily_quota")
                before=len(challenge_requests)
                time.sleep(.25)
                assert len(challenge_requests)==before==1
                p.send_signal(signal.SIGHUP)
                until(telemetry_limited.is_set,75)
                until(lambda: status.exists() and json.loads(status.read_text()).get("last_http")==429 and json.loads(status.read_text()).get("last_error")=="upload_backoff")
                assert pending.read_bytes()==limited_body[0]
                time.sleep(.25)
                assert len(fault_requests)==1 and not accepted
                p.send_signal(signal.SIGHUP)
            until(committed.is_set, 75)
            producer, bid, body, count = first[0]
            assert pending.read_bytes() == body
            if faults:
                until(lambda: status.exists() and json.loads(status.read_text()).get("last_http")==200 and json.loads(status.read_text()).get("last_error")=="upload_backoff")
                assert pending.read_bytes()==body==limited_body[0]
                assert json.loads(status.read_text())["last_ack_uptime_ms"]==0
            if saturation:
                assert body == seeded
                until(lambda: overlap, 12)
                assert peak["tmpfs_bytes"] >= 512 * 1024
                if source_capture:
                    until(lambda: source_overlap and source_done.exists(), 5)
                    # Full ordinary queue contains only higher-priority core
                    # items. The completed optional sample is shed, never
                    # evicts a pinned record or core/accounting data.
                    until(lambda: status.exists() and
                          json.loads(status.read_text())["collector_attempts"]["process_memory"] is not None, 12)
                    attempt = json.loads(status.read_text())["collector_attempts"]["process_memory"]
                    assert not attempt["published"] and attempt["duration_ms"] >= 0
                    assert pending.read_bytes() == body
                    print("SOURCE_CAPTURE", json.dumps({"tasks":256,"completed":True,"attempt":attempt,
                          "overlap_sample":overlap_sample},sort_keys=True),flush=True)
            p.kill()
            assert p.wait(timeout=5) == -signal.SIGKILL
            release.set()
            assert pending.read_bytes() == body
            if withdrawal:
                # Consent changes while the daemon is dead. The immutable
                # ambiguous batch is still retained, but cannot be resent.
                conf = root / "config/nicx-telemetry"
                conf.write_text(conf.read_text().replace(" option logs_enabled '1'", " option logs_enabled '0'"))
                consent_off.set()
            if rotation:
                revoked.set()
            p = launch()
            if rotation:
                until(rejected.is_set)
                until(lambda: status.exists() and json.loads(status.read_text()).get("last_error") == "credentials_rejected")
                assert pending.read_bytes() == body and not retries and not replayed.is_set()
                # Test-only credential publication in private fixture tmpfs.
                next_token = token.with_name("token.next")
                next_token.touch(mode=0o600)
                next_token.write_text(REPLACEMENT + "\nhttps://fixture.invalid\n" + DEVICE + "\n")
                next_token.replace(token)
                p.send_signal(signal.SIGHUP)
            until(replayed.is_set)
            # Receipt must settle the original pending envelope, not just
            # reach the server. The daemon may have sealed a different one.
            def settled():
                try:
                    return pending.read_bytes() != body
                except FileNotFoundError:
                    return True
            until(settled)
            until(lambda: status.exists() and
                  json.loads(status.read_text())["last_ack_uptime_ms"] > 0)
            snapshot = json.loads(status.read_text())
            assert snapshot["producer_id"] == producer
            assert snapshot["session_gap_uncertain"]
            if withdrawal:
                assert recovered and all(b == bid for b in recovered) and not retries
                until(public_after_withdrawal.is_set)
                # No unpinned private data remains in the durable spool.
                spool = pending.parent
                assert not list(spool.glob("i19-*")) and not list(spool.glob("i20-*"))
            else:
                assert retries and all(raw == body for raw in retries)
            assert len(batches[bid][1]["items"]) == count
            assert len([item for key, item in accepted.items()
                        if key[0] == producer and item in json.loads(body)["items"]]) == count
            p.send_signal(signal.SIGTERM)
            assert p.wait(timeout=5) == 0
            assert not json.loads(status.read_text())["running"]
            assert not errors, errors
            if saturation:
                print("SATURATION", json.dumps({"initial_queue_bytes": 512 * 1024,
                    "pending_bytes": len(body), "pending_items": count,
                    "overlap": overlap, "source_capture":bool(source_capture), "source_overlap":source_overlap, "withdrawal": withdrawal, "host_process_peak": peak,
                    "emulated": any("qemu" in x for x in daemon_command)}, sort_keys=True))
            settlement = ("exact receipt recovery without private retransmission" if withdrawal else
                          "revocation pause, rotated credential registration and exact replay" if rotation else
                          "registration and telemetry quota backoff, mismatched ACK, exact replay" if faults else "exact replay")
            print(f"PASS native online daemon: committed lost ACK, SIGKILL, {settlement} ({count} items), same producer, uncertainty and graceful shutdown")
        finally:
            release.set()
            if p is not None and p.poll() is None:
                p.kill()
                p.wait(timeout=5)
            server.shutdown()
            server.server_close()
            worker.join(timeout=5)
