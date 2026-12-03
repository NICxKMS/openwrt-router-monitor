"""Local, synthetic HTTPS fixture. Never log authorization or bodies."""
import gzip
import http.server
import pathlib
import ssl
import sys
import time

ROOT = pathlib.Path(sys.argv[1])
def incompressible():
    random = 0xa135b792
    out = bytearray()
    for _ in range(80000):
        random ^= (random << 13) & 0xffffffff
        random ^= random >> 17
        random ^= (random << 5) & 0xffffffff
        out.append(random & 255)
    return bytes(out)

RANDOM_BODY = incompressible()
class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *_args):
        pass

    def do_POST(self):
        if self.path != "/api/v2/telemetry":
            self.send_error(404)
            return
        if self.headers.get("Authorization") != "Bearer nxd_" + "a" * 64:
            self.send_error(401)
            return
        try:
            n = int(self.headers.get("Content-Length", ""))
        except ValueError:
            self.send_error(400)
            return
        if not 0 < n <= 80000:
            self.send_error(400)
            return
        body = self.rfile.read(n)
        if len(body) != n:
            self.send_error(400)
            return
        gz = self.headers.get("Content-Type") == "application/gzip"
        if gz:
            try:
                body = gzip.decompress(body)
            except (OSError, EOFError):
                self.send_error(400)
                return
            if len(body) != 40000 or body != b"gzip" + b"a" * 39996 or n >= len(body):
                self.send_error(400)
                return
        status, reply, headers = 200, b"ok", []
        if body == b"retry":
            status, headers = 429, [("Retry-After", "99999999999999999")]
        elif body == b"duplicate":
            status, headers = 429, [("Retry-After", "120"), ("Retry-After", "5")]
        elif body == b"redirect":
            status, headers = 302, [("Location", "https://127.0.0.1:1/never")]
        elif body == b"m" * 80000:
            reply = b"r" * 32768
        elif body == b"oversize":
            reply = b"x" * 32769
        elif body == b"slow":
            time.sleep(2)
        elif body not in (b"ok", RANDOM_BODY) and not gz:
            status = 400
        self.send_response(status)
        for key, val in headers:
            self.send_header(key, val)
        self.send_header("Content-Length", str(len(reply)))
        self.end_headers()
        try:
            self.wfile.write(reply)
        except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
            pass

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.minimum_version = ssl.TLSVersion.TLSv1_2
ctx.load_cert_chain(ROOT / "cert.pem", ROOT / "key.pem")
server.socket = ctx.wrap_socket(server.socket, server_side=True)
(ROOT / "port").write_text(str(server.server_address[1]), encoding="ascii")
server.serve_forever()
