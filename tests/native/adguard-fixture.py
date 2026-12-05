"""Local-only AdGuard projection and authorization tests."""
import base64
import http.server
import json
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

mode = "valid"
redirect_calls = []
class RedirectTarget(http.server.BaseHTTPRequestHandler):
    def log_message(self,*_): pass
    def do_GET(self):
        redirect_calls.append((self.path,self.headers.get("Authorization")))
        self.send_error(403)
target=http.server.ThreadingHTTPServer(("127.0.0.1",0),RedirectTarget)
target_thread=threading.Thread(target=target.serve_forever,daemon=True);target_thread.start()
calls = []
secret = "fixture-user:fixture-pass"
expected = "Basic " + base64.b64encode(secret.encode()).decode()
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*_): pass
    def do_GET(self):
        calls.append((self.path,self.headers.get("Authorization")))
        assert self.path=="/control/stats?recent=3600000"
        status, body = 200, b'{"num_dns_queries":12,"num_blocked_filtering":3,"avg_processing_time":0.002,"top_clients":[{"private.example":1}]}'
        if mode=="auth" and self.headers.get("Authorization")!=expected: status,body=401,b""
        if mode=="redirect": status,body=302,b""
        if mode=="bad": body=b'{"num_dns_queries":0,"num_blocked_filtering":1}'
        if mode=="oversize": body=b"x"*32769
        self.send_response(status)
        if status==302:self.send_header("Location",f"http://127.0.0.1:{target.server_port}/not-allowed")
        self.send_header("Content-Length",str(len(body)));self.end_headers()
        try:self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):pass
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler)
thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
try:
    with tempfile.TemporaryDirectory(prefix="nicx-ag-") as d:
        path=Path(d)/"adguard.netrc"
        def run(status,expected_calls=1,address="127.0.0.1",port=None):
            before=len(calls)
            output=subprocess.check_output([*sys.argv[1:],str(port or server.server_port),d,address],timeout=5,text=True)
            assert "private.example" not in output and "fixture-pass" not in output
            data=json.loads(output)["detail"]["adguard_stats"]
            assert data["status"]==status,(data,status)
            assert len(calls)-before==expected_calls
            return data
        run("invalid_configuration",0,"192.0.2.123")
        run("invalid_configuration",0,"localhost")
        assert run("observed")["queries"]==12
        mode="auth";run("authentication_required")
        path.write_text("machine 127.0.0.1 login fixture-user password fixture-pass\n");path.chmod(0o600)
        assert run("observed")["blocked_filtering"]==3
        assert calls[-1][1]==expected
        path.chmod(0o644);run("invalid_configuration",0)
        path.unlink();path.symlink_to("/dev/null");run("invalid_configuration",0)
        path.unlink()
        mode="redirect"
        run("query_failed")
        path.write_text("machine 127.0.0.1 login fixture-user password fixture-pass\n");path.chmod(0o600)
        run("query_failed");assert calls[-1][1]==expected
        assert redirect_calls==[],redirect_calls
        path.unlink()
        mode="bad";run("invalid_response")
        mode="oversize";run("query_failed")
        # Exercise an assigned non-loopback listener without external traffic.
        if shutil.which("ip"):
            interfaces=json.loads(subprocess.check_output(["ip","-j","-4","addr","show","up"],text=True))
            local=next((a["local"] for i in interfaces for a in i.get("addr_info",[])
                        if a.get("family")=="inet" and a.get("scope")=="global"),None)
            if local:
                lan=http.server.ThreadingHTTPServer((local,0),Handler)
                worker=threading.Thread(target=lan.serve_forever,daemon=True);worker.start()
                try:
                    mode="auth";run("authentication_required",address=local,port=lan.server_port)
                    path.write_text(f"machine {local} login fixture-user password fixture-pass\n");path.chmod(0o600)
                    assert run("observed",address=local,port=lan.server_port)["queries"]==12
                    assert calls[-1][1]==expected
                    print("PASS explicitly assigned local IPv4 AdGuard listener")
                finally:
                    lan.shutdown();lan.server_close();worker.join()

    print("PASS local-only AdGuard HTTP, aggregate projection, netrc, auth refusal, symlink/mode, redirect and size cap")
finally:
    server.shutdown();server.server_close();thread.join()
    target.shutdown();target.server_close();target_thread.join()
