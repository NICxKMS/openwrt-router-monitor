#!/usr/bin/env python3
"""Isolated same-payload SDK spike. Host C vs BusyBox shell; optional target
emulation is functional only, not router CPU/PSS evidence."""
import argparse
import hashlib
import http.server
import json
import os
import pathlib
import select
import signal
import ssl
import statistics
import subprocess
import tempfile
import threading
import time

HERE = pathlib.Path(__file__).resolve().parent


def tree_memory(pid):
    """Sample PSS/RSS for the current process tree; exited children can be missed."""
    stack = [pid]
    seen = set()
    pss = rss = None
    while stack:
        p = stack.pop()
        if p in seen:
            continue
        seen.add(p)
        try:
            children = pathlib.Path(f"/proc/{p}/task/{p}/children").read_text()
            stack.extend(map(int, children.split()))
        except OSError:
            # Child enumeration is optional on some kernels. The current
            # process's memory counters can still be readable.
            pass
        try:
            lines = pathlib.Path(f"/proc/{p}/smaps_rollup").read_text().splitlines()
        except OSError:
            continue
        for line in lines:
            if line.startswith("Pss:"):
                pss = (pss or 0) + int(line.split()[1])
            elif line.startswith("Rss:"):
                rss = (rss or 0) + int(line.split()[1])
    return pss, rss


def peak(previous, current):
    return previous if current is None else current if previous is None else max(previous, current)


def measure(cmd):
    start = time.perf_counter()
    # A file-backed stderr cannot deadlock a child when its diagnostic output
    # exceeds the pipe capacity. Only stdout participates in marker timing.
    with tempfile.TemporaryFile() as stderr:
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=stderr, start_new_session=True)
        output = bytearray()
        first = None
        peak_pss = peak_rss = None
        try:
            while True:
                if time.perf_counter()-start > 40:
                    raise TimeoutError(cmd[0])
                pss, rss = tree_memory(p.pid)
                peak_pss, peak_rss = peak(peak_pss, pss), peak(peak_rss, rss)
                if select.select([p.stdout], [], [], .005)[0]:
                    output.extend(os.read(p.stdout.fileno(), 4096))
                    if first is None and b"first\n" in output:
                        first = time.perf_counter()-start
                pid, status, usage = os.wait4(p.pid, os.WNOHANG)
                if pid:
                    p.returncode = os.waitstatus_to_exitcode(status)
                    output.extend(p.stdout.read())
                    stderr.seek(0)
                    error = stderr.read(8192).decode(errors="replace")
                    if p.returncode or output != b"first\ndone\n" or first is None:
                        raise RuntimeError(f"{cmd[0]}: rc={p.returncode}, {output!r}, {error}")
                    return dict(cpu_s=usage.ru_utime+usage.ru_stime, wall_s=time.perf_counter()-start,
                                first_sample_ms=first*1000, sampled_peak_pss_kib=peak_pss,
                                sampled_peak_rss_kib=peak_rss,
                                memory_availability={
                                    "pss": "sampled" if peak_pss is not None else "no readable Pss sample",
                                    "rss": "sampled" if peak_rss is not None else "no readable Rss sample"})
        finally:
            if p.returncode is None:
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                p.wait()
            p.stdout.close()


def validate_batches(accepted, expected):
    if len(accepted)!=8 or [x for batch in accepted for x in batch]!=expected:
        raise RuntimeError("incomplete or mismatched benchmark uploads")


def validate_results(result):
    digest=result["c"][0]["digest"]
    if any(x["digest"]!=digest for series in result.values() for x in series):
        raise RuntimeError("benchmark payload digest mismatch")
    if any(x["tls_connections"]!=1 for x in result["c"]+result["target"]):
        raise RuntimeError("native benchmark did not reuse one TLS connection")


def median_metric(series, metric):
    values=[x[metric] for x in series if x[metric] is not None]
    return statistics.median(values) if values else None


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", required=True)
    p.add_argument("--busybox", required=True)
    p.add_argument("--target", nargs="+", action="append", default=[])
    p.add_argument("--pairs", type=int, default=5)
    args = p.parse_args()
    if not 1 <= args.pairs <= 20:
        p.error("pairs must be 1–20")
    with tempfile.TemporaryDirectory(prefix="nicx-sdk-bench-", dir="/dev/shm") as tmp:
        root = pathlib.Path(tmp)
        fixture = root/"fixture"
        fixture.mkdir()
        expected = []
        for i in range(128):
            d = fixture/str(i)
            d.mkdir()
            fields = [1000+i*100, 200+i, 500+i*20, 10000+i*200, 50+i, 10+i, 20+i, 0, 0, 0]
            cpu = " ".join(map(str, fields))
            (d/"stat").write_text(f"cpu  {cpu}\ncpu0 {cpu}\nctxt {10000+i}\n")
            (d/"meminfo").write_text(f"MemTotal:  444272 kB\nMemAvailable: {260000-i} kB\nMemFree:  12345 kB\nCached:  50000 kB\nSlab:  10000 kB\nSReclaimable:  1000 kB\nSUnreclaim:  9000 kB\n")
            (d/"loadavg").write_text("0.25 0.30 0.42 1/50 100\n")
            expected.append([i, sum(fields[:8]), 444272, 260000-i, .25])
        cert, key = root/"cert.pem", root/"key.pem"
        subprocess.run(["openssl","req","-x509","-newkey","rsa:2048","-nodes","-days","1",
                        "-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1",
                        "-keyout",str(key),"-out",str(cert)], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        accepted, connections = [], []
        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            def setup(self):
                super().setup()
                connections.append(1)
            def log_message(self, *_args):
                pass
            def do_POST(self):
                n = int(self.headers.get("Content-Length", "0"))
                if self.path != "/fixture" or not 0 < n <= 8192:
                    self.send_error(400)
                    return
                batch = json.loads(self.rfile.read(n))
                if batch != expected[len(accepted)*16:(len(accepted)+1)*16] or len(batch) != 16:
                    self.send_error(422)
                    return
                accepted.append(batch)
                self.send_response(200)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        url = f"https://127.0.0.1:{server.server_port}/fixture"
        common = [str(fixture), url, str(cert)]
        commands = {"shell":[args.busybox,"sh",str(HERE/"native-feasibility.sh"),*common,args.busybox],
                    "c":[args.host,*common]}
        result = {"shell":[], "c":[], "target":[]}
        def run(name, cmd):
            accepted.clear()
            connections.clear()
            row = measure(cmd)
            validate_batches(accepted,expected)
            row.update(accepted_rows=128, requests=8, tls_connections=len(connections),
                       digest=hashlib.sha256(json.dumps(accepted,separators=(",",":")).encode()).hexdigest())
            result[name].append(row)
        try:
            for i in range(args.pairs):
                for name in ("shell","c") if i%2==0 else ("c","shell"):
                    run(name,commands[name])
                    print(json.dumps({"variant":name,"run":i+1,**result[name][-1]}),flush=True)
            for cmd in args.target:
                run("target",cmd+common)
                print(json.dumps({"variant":"target-functional-only",**result["target"][-1]}),flush=True)
            validate_results(result)
            metrics = ("cpu_s","wall_s","first_sample_ms","sampled_peak_pss_kib","sampled_peak_rss_kib","tls_connections")
            print(json.dumps({"median":{name:{m:median_metric(result[name],m) for m in metrics}
                                        for name in ("shell","c")},
                              "memory_samples": {name:{m:sum(x[m] is not None for x in result[name])
                                  for m in ("sampled_peak_pss_kib","sampled_peak_rss_kib")} for name in ("shell","c")},
                              "pairs":args.pairs}),flush=True)
        finally:
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == "__main__":
    main()
