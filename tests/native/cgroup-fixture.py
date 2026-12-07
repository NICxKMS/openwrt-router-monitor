"""Procd parent hierarchy with duplicate leaves, stale PID and partial controller."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
with tempfile.TemporaryDirectory(prefix="nicx-cgroup-") as d:
    root=Path(d);proc=root/"proc";cg=root/"cgroup";proc.mkdir();cg.mkdir()
    (proc/"stat").write_text("cpu 1 0 0 1 0 0 0 0 0 0\ncpu0 1 0 0 1 0 0 0 0 0 0\ncpu1 1 0 0 1 0 0 0 0 0 0\n")
    (cg/"cgroup.controllers").write_text("cpu memory\n")
    services=cg/"services";services.mkdir();(services/"cgroup.subtree_control").write_text("cpu memory\n")
    for pid,start,name in [(42,100,"nicx-telemetry"),(43,101,"nicx-telemetry"),(44,102,"other"),(45,103,"dnsmasq")]:
        task=proc/str(pid);task.mkdir()
        # stat fields 3..22: state, ppid, 16 fields, starttime.
        (task/"stat").write_text(f"{pid} (fixture) S 1 "+"0 "*17+f"{start} 0 0\n")
        (task/"cgroup").write_text(f"0::/services/{name}/instance1\n")
    for name in ("nicx-telemetry","dnsmasq","other"):
        p=services/name;p.mkdir();leaf=p/"instance1";leaf.mkdir()
        (p/"cgroup.subtree_control").write_text("cpu memory\n")
        (p/"cpu.stat").write_text("usage_usec 1500000\nuser_usec 1000000\nsystem_usec 500000\n")
        (p/"memory.current").write_text("123456\n")
        (p/"memory.peak").write_text("200000\n")
        (p/"memory.swap.current").write_text("0\n")
        (p/"memory.stat").write_text("anon 10000\nfile 20000\nkernel 3000\nslab 1000\n")
        (p/"memory.events").write_text("oom 1\noom_kill 0\n")
        if name!="dnsmasq":(leaf/"memory.current").write_text("123456\n")
        if name=="nicx-telemetry":
            second=p/"instance2";second.mkdir();(second/"memory.current").write_text("123456\n")
    rows=[json.loads(s) for s in subprocess.check_output([*sys.argv[1:],str(proc),str(cg)],text=True,timeout=10).splitlines()]
    a,b,c,partial=[r["detail"]["service_resources"] for r in rows]
    assert a["rows"][0]["window_s"]==1
    assert a["rows"][0]["cpu_pct"]==25 and a["rows"][0]["core_equivalent_pct"]==50
    assert a["rows"][0]["swap_bytes"]==0 and a["rows"][0]["oom_kill"]==0
    assert b["rows"][0]["cpu_pct"] is None and b["rows"][1]["cpu_pct"]==25
    assert c["reported_services"]==0 and c["omitted_or_unverified"]==3
    assert rows[2]["detail"]["service_resources_omitted"]=="combined_byte_budget"
    assert partial["online_cores"]==0 and partial["reported_services"]>0
    assert all(r["cpu_pct"] is None and r["core_equivalent_pct"] is None and r["window_s"] is None for r in partial["rows"])
    assert any(r["memory_bytes"]==123456 for r in partial["rows"])
    assert all("instance1" not in json.dumps(r) for r in rows)
    for r in rows:print(json.dumps(r,separators=(",",":")))
print("PASS procd cgroup membership/duplicate leaf/partial memory/CPU interval/identity reset/budget",file=sys.stderr)
