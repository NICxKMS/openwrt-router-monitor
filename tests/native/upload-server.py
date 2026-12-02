"""Synthetic local V2 transport server. No external calls or real credentials."""
import gzip
import http.server
import json
import pathlib
import ssl
import sys

ROOT = pathlib.Path(sys.argv[1])
DEVICE = "12345678-1234-4123-8123-123456789abc"
BOOT = "11111111-1111-4111-8111-111111111111"
PRODUCER = "22222222-2222-4222-8222-222222222222"
CHALLENGE = "44444444-4444-4444-8444-444444444444"
batches = {}
fences = set()
registered = set()
gzip_refused = False
diagnostic_polls = 0

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *_args):
        pass
    def send_json(self, data, status=200, hint=None):
        raw = json.dumps(data, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Content-Type", "application/json")
        if hint is not None:
            self.send_header("X-Nicx-Diagnostic-Pending", hint)
        self.end_headers()
        self.wfile.write(raw)
    def do_POST(self):
        global gzip_refused, diagnostic_polls
        auth = self.headers["Authorization"]
        assert auth in ("Bearer nxd_" + "a" * 64, "Bearer nxd_" + "b" * 64)
        scope = auth[-1]
        gz = self.headers["Content-Type"] == "application/gzip"
        n = int(self.headers["Content-Length"])
        assert 0 < n <= 80000
        raw = self.rfile.read(n)
        if gz:
            raw = gzip.decompress(raw)
        d = json.loads(raw)
        assert d["device_id"] == DEVICE and d["boot_id"] == BOOT and d["producer_id"] == PRODUCER
        assert d["schema_version"] == 2
        route = self.path.removeprefix("/api/v2/")
        if route == "registration-challenge":
            assert set(d) == {"schema_version", "device_id", "boot_id", "producer_id", "uptime_ms"}
            return self.send_json({"challenge": CHALLENGE})
        if route == "register":
            assert d["challenge"] == CHALLENGE
            registered.add(scope)
            return self.send_json({"schema_version": 2, "active": True, "producer_key": "123"})
        assert scope in registered
        if route == "diagnostic-poll":
            assert set(d) == {"schema_version", "device_id", "boot_id", "producer_id", "uptime_ms"}
            assert scope == "b" and any(any(i["stream"] == "memory" and i["seq"] == 14
                for i in json.loads(raw)["items"]) for raw in batches.values())
            diagnostic_polls += 1
            assert diagnostic_polls <= 2
            return self.send_json({"request": {"id": BOOT, "kind": "ppe" if diagnostic_polls == 1 else "invalid",
                                                "expires_at": "2028-01-01T00:00:00Z"}})
        bid = d["batch_id"]
        if route == "recover-batch":
            assert set(d) == {"schema_version", "device_id", "boot_id", "producer_id", "batch_id"} and bid in batches
            fences.add(bid)
            return self.send_json({"schema_version": 2, "device_id": DEVICE, "batch_id": bid, "abandoned": True})
        assert route == "telemetry" and bid not in fences
        if bid in batches:
            assert batches[bid] == raw  # identical uncompressed body on every retry
        else:
            batches[bid] = raw
        seqs = [item["seq"] for item in d["items"] if item["stream"] == "memory"]
        logs = [item for item in d["items"] if item["stream"] == "logs"]
        if logs:
            assert seqs == [1] and len(logs) == 1 and len(fences) == 0
            return self.send_json({"schema_version": 2, "device_id": DEVICE, "batch_id": bid, "items": []})
        if 2 in seqs:
            return self.send_json({"error": "validation_failed"}, 400)
        if 4 in seqs and not gzip_refused:
            assert gz
            gzip_refused = True
            return self.send_json({"error": "json_required"}, 415)
        if 4 in seqs:
            assert not gz
        if 13 in seqs and scope == "a":
            return self.send_json({"error": "unauthorized"}, 401)
        if 13 in seqs:
            assert scope == "b"
        want = self.headers.get("X-Nicx-Diagnostics")
        if 14 in seqs or 15 in seqs:
            assert want == "1"
        elif 16 in seqs:
            assert want is None
        return self.send_json({"schema_version": 2, "device_id": DEVICE, "batch_id": bid,
                               "items": [{"stream": i["stream"], "seq": i["seq"], "status": "stored"} for i in d["items"]]},
                              hint="0" if 14 in seqs else "1" if 15 in seqs else None)

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.minimum_version = ssl.TLSVersion.TLSv1_2
ctx.load_cert_chain(ROOT / "cert.pem", ROOT / "key.pem")
server.socket = ctx.wrap_socket(server.socket, server_side=True)
(ROOT / "port").write_text(str(server.server_address[1]), encoding="ascii")
server.serve_forever()
