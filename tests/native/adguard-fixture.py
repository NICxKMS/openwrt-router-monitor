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
peers = []
secret = "fixture-user:fixture-pass"
expected = "Basic " + base64.b64encode(secret.encode()).decode()
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*_): pass
    def do_GET(self):
        calls.append((self.path,self.headers.get("Authorization")))
        peers.append(self.client_address[0])
        if self.path=="/control/querylog/config":
            body=json.dumps({"enabled":mode!="log_disabled","ignored":["private.example"]}).encode()
            self.send_response(200);self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body);return
        if self.path=="/control/querylog?limit=16":
            rows=[{"status":"NOERROR","cached":True,"elapsedMs":"1.5","question":{"name":"private.example"},"client":"192.0.2.1"},
                  {"status":"SERVFAIL","cached":False,"elapsedMs":"3.5"},{"status":"NXDOMAIN"},
                  {"elapsedMs":"invalid"}]
            if mode=="log_oversize":rows*=5
            body=json.dumps({"data":rows}).encode()
            self.send_response(200);self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body);return
        assert self.path=="/control/stats?recent=3600000"
        status, body = 200, b'{"num_dns_queries":12,"num_blocked_filtering":3,"num_replaced_safebrowsing":0,"num_replaced_safesearch":2,"avg_processing_time":0.002,"top_clients":[{"private.example":1}]}'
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
        def run(status,expected_calls=1,address="127.0.0.1",port=None,extended=False):
            before=len(calls)
            output=subprocess.check_output([*sys.argv[1:],str(port or server.server_port),d,address,*(["extended"] if extended else [])],timeout=6,text=True)
            assert "private.example" not in output and "fixture-pass" not in output and "192.0.2.1" not in output
            data=json.loads(output)["detail"]["adguard_stats"]
            assert data["status"]==status,(data,status)
            assert len(calls)-before==expected_calls
            return data
        run("invalid_configuration",0,"0.0.0.0")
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
        mode="valid"
        normal=run("observed")
        assert "query_log_enabled" not in normal and "protection" not in normal
        path.write_text("machine 127.0.0.1 login fixture-user password fixture-pass\n");path.chmod(0o600)
        extended=run("observed",3,extended=True)
        assert all(auth==expected for _,auth in calls[-3:])
        assert extended["protection"]=={"safe_browsing":0,"safe_search":2}
        assert extended["query_log_enabled"] is True
        assert extended["query_log_sample"]=={"status":"observed","records":4,"responses":{"noerror":1,"nxdomain":1,"servfail":1,"refused":0,"other":0,"unknown":1},"cache_known":2,"cache_hits":1,"latency_known":2,"average_processing_ms":2.5}
        mode="log_disabled"
        disabled=run("observed",2,extended=True)
        assert disabled["query_log_enabled"] is False and "query_log_sample" not in disabled
        mode="log_oversize"
        assert run("observed",3,extended=True)["query_log_sample"]=={"status":"unavailable"}
        path.unlink()
        mode="auth"
        assert "query_log_sample" not in run("authentication_required",1,extended=True)


        # Exercise an assigned non-loopback listener without external traffic.
        assert shutil.which("ip"), "iproute2 required for assigned IPv4 fixture"
        interfaces=json.loads(subprocess.check_output(["ip","-j","-4","addr","show","up"],text=True))
        local=next((a["local"] for i in interfaces for a in i.get("addr_info",[])
                    if a.get("family")=="inet" and a.get("scope")=="global"),None)
        assert local, "Non-loopback assigned IPv4 required for fixture"
        lan=http.server.ThreadingHTTPServer((local,0),Handler)
        worker=threading.Thread(target=lan.serve_forever,daemon=True);worker.start()
        try:
            mode="auth";run("authentication_required",address=local,port=lan.server_port)
            path.write_text(f"machine {local} login fixture-user password fixture-pass\n");path.chmod(0o600)
            assert run("observed",address=local,port=lan.server_port)["queries"]==12
            assert calls[-1][1]==expected and peers[-2:]==[local,local]
            print("PASS explicitly assigned local IPv4 AdGuard listener and peer")
        finally:
            lan.shutdown();lan.server_close();worker.join()

    print("PASS local-only AdGuard HTTP, aggregate projection, netrc, auth refusal, symlink/mode, redirect and size cap")
finally:
    server.shutdown();server.server_close();thread.join()
    target.shutdown();target.server_close();target_thread.join()
