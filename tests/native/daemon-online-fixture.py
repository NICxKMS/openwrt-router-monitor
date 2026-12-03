"""Real native daemon + verified loopback HTTPS; lost ACK and SIGKILL replay.

Usage: daemon-online-fixture.py <daemon command...> --http <helper command...>
The helper must be compiled with NV_HTTP_FIXTURE. No real tokens or network.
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
    lines = ["config telemetry 'main'", " option protocol_version '2'", " option enabled '1'",
             " option endpoint 'https://fixture.invalid'", f" option device_id '{DEVICE}'",
             " option logs_enabled '0'", " option diagnostics_enabled '0'",
             " option v2_remote_diagnostics '0'", " option adaptive_sampling '0'"]
    lines.extend(f" option v2_{name}_enabled '{int(name in ('cpu','memory'))}'" for name in STREAMS)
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
    lock = threading.Lock()

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_args):
            pass

        def reply(self, data):
            raw = json.dumps(data, separators=(",", ":")).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(raw)

        def do_POST(self):
            try:
                assert self.headers["Authorization"] == "Bearer " + TOKEN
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
                if route == "/api/v2/registration-challenge":
                    return self.reply({"challenge": CHALLENGE})
                if route == "/api/v2/register":
                    assert data["challenge"] == CHALLENGE
                    registrations.add(producer)
                    return self.reply({"schema_version": 2, "active": True, "producer_key": "123"})
                assert route == "/api/v2/telemetry" and producer in registrations
                bid = data["batch_id"]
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
        command = [*http_command, str(root / "cert.pem"),
                   f"fixture.invalid:443:127.0.0.1:{server.server_port}"]
        helper.write_text("#!/bin/sh\nexec " + shlex.join(command) + "\n")
        helper.chmod(0o700)
        state = root / "state"
        pending = state / "native-v2/active/spool/pending-body"
        status = state / "status.json"
        p = None

        def launch():
            return subprocess.Popen([*daemon_command, str(root), str(helper)],
                                    stdin=subprocess.DEVNULL)

        def until(predicate, seconds=25):
            end = time.monotonic() + seconds
            while time.monotonic() < end:
                assert p.poll() is None, ("daemon exited", p.returncode)
                assert not errors, errors
                if predicate():
                    return
                time.sleep(.025)
            raise AssertionError(("fixture deadline", first, len(retries), errors))

        try:
            p = launch()
            until(committed.is_set, 75)
            producer, bid, body, count = first[0]
            assert pending.read_bytes() == body
            p.kill()
            assert p.wait(timeout=5) == -signal.SIGKILL
            release.set()
            assert pending.read_bytes() == body
            p = launch()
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
            assert retries and all(raw == body for raw in retries)
            assert len(batches[bid][1]["items"]) == count
            assert len([item for key, item in accepted.items()
                        if key[0] == producer and item in json.loads(body)["items"]]) == count
            p.send_signal(signal.SIGTERM)
            assert p.wait(timeout=5) == 0
            assert not json.loads(status.read_text())["running"]
            assert not errors, errors
            print(f"PASS native online daemon: committed lost ACK, SIGKILL, exact replay ({count} items), same producer, uncertainty and graceful shutdown")
        finally:
            release.set()
            if p is not None and p.poll() is None:
                p.kill()
                p.wait(timeout=5)
            server.shutdown()
            server.server_close()
            worker.join(timeout=5)
