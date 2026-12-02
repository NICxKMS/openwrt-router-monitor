"""Compare valid CPU/memory projection against the retained shell oracle.
Missing/contradictory measurements are intentionally stricter in C.
All fixtures are synthetic and never reach a deployed database.
"""
import json
import pathlib
import random
import subprocess
import sys
import tempfile

repo = pathlib.Path(sys.argv[1])
cmd = sys.argv[2:]
lib = repo / "openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry"
rng = random.Random(8261)
count = 0

def native(*args):
    return json.loads(subprocess.check_output([*cmd, *map(str, args)], timeout=10))

def awk(script, path, **variables):
    args = ["awk"]
    for k, v in variables.items():
        args += ["-v", f"{k}={v}"]
    return json.loads(subprocess.check_output([*args, "-f", str(lib/script), str(path)], timeout=10))

def approx(a, b, eps=0.011):
    if isinstance(a, dict):
        assert a.keys() == b.keys(), (a, b)
        for k in a:
            approx(a[k], b[k], eps)
    elif isinstance(a, list):
        assert len(a) == len(b)
        for x, y in zip(a,b,strict=True):
            approx(x,y,eps)
    elif isinstance(a, (float,int)) and isinstance(b, (float,int)):
        assert abs(a-b) <= eps, (a,b)
    else:
        assert a == b, (a,b)

with tempfile.TemporaryDirectory(prefix="nicx-core-oracle.") as directory:
    root = pathlib.Path(directory)
    before, after, state = [root/n for n in ("before","after","state")]
    def cpu_text(rows):
        return "".join(name+" "+" ".join(map(str,ticks))+"\n" for name,ticks in rows.items())+"ctxt 9007199254740993\nintr 0 1 2\n"
    for i in range(48):
        cores = rng.randrange(1,9)
        a={name:[rng.randrange(1000,100000) for _ in range(10)] for name in ["cpu",*[f"cpu{x}" for x in range(cores)]]}
        b={}
        for name, ticks in a.items():
            d=[rng.randrange(0,100) for _ in range(10)]
            d[8]=min(d[0],d[8]);d[9]=min(d[1],d[9])
            b[name]=[x+y for x,y in zip(ticks,d,strict=True)]
        if i%6==1:b["cpu"][4]=a["cpu"][4]-1
        if i%6==2:del b[f"cpu{cores-1}"]
        if i%6==3:b[f"cpu{cores}"]=[1]*10
        if i%6==4:b["cpu"]=a["cpu"][:]
        before.write_text(cpu_text(a));after.write_text(cpu_text(b));state.unlink(missing_ok=True)
        awk("cpu.awk",before,state=state,uptime=10)
        old=awk("cpu.awk",after,state=state,uptime=20)
        item=native("cpu",before,after)
        approx(item["detail"]["cpu"],old)
        assert item["values"]["cpu_pct"]==item["detail"]["cpu"]["cpu_pct"]
        count+=1
        print(json.dumps(item,separators=(",",":")))
    names=["MemTotal","MemAvailable","MemFree","Cached","Slab","SReclaimable","SUnreclaim"]
    for i in range(32):
        values={"MemTotal":444272,"MemAvailable":rng.randrange(0,444273)}
        values.update({k:rng.randrange(0,60000) for k in names[2:] if rng.randrange(2)})
        after.write_text("".join(f"{k}: {v} kB\n" for k,v in values.items()))
        old=awk("memory.awk",after)
        item=native("memory",after)
        assert item["detail"]==old
        count+=1
        print(json.dumps(item,separators=(",",":")))
    # Real native readers on populated kernel-shaped source paths.
    proc,psi,net,block=[root/n for n in ("proc","psi","net","block")]
    for path in (proc,psi,net,block):path.mkdir()
    (proc/"meminfo").write_text("Slab: 200 kB\nSReclaimable: 80 kB\nSUnreclaim: 120 kB\nSwapTotal: 1000 kB\nSwapFree: 0 kB\n")
    (proc/"vmstat").write_text("pgmajfault 0\npgfault 42\noom_kill 1\n")
    (psi/"memory").write_text("some avg10=1.20 avg60=0.50 avg300=0.30 total=1000000\nfull avg10=0.12 avg60=0.10 avg300=0.01 total=500000\n")
    (net/"softnet_stat").write_text("00000064 0000000a 0000000a 0 0 0 0 0 0 00000010 00000002 00000004 00000000 00000001 00000003\n")
    (proc/"softirqs").write_text(" CPU0\nNET_RX: 100\nNET_TX: 200\n")
    (block/"zram0").mkdir()
    (block/"zram0/mm_stat").write_text("200000 100000 150000 0 200000 5 1 2 3\n")
    (block/"zram0/io_stat").write_text("0 1 2 3\n")
    item=native("pressure",proc,psi,net,block)
    detail=item["detail"]["memory_activity"]
    assert {v["name"]:v["total"] for v in detail["vm"]}=={"pgmajfault":0,"pgfault":42,"oom_kill":1}
    assert detail["swap"]=={"total_kb":1000,"free_kb":0}
    assert detail["slab"]["unreclaimable_kb"]==120
    assert next(v for v in detail["psi"] if v["scope"]=="full")["avg10"]==0.12
    assert detail["zram"][0]["allocated_bytes"]==150000
    assert item["detail"]["softnet"]["cores"][0]["backlog"]==4
    print(json.dumps(item,separators=(",",":")))
    # Absence of sources does not become healthy zero.
    for path in (proc/"meminfo",proc/"vmstat",proc/"softirqs",psi/"memory",net/"softnet_stat",block/"zram0/mm_stat",block/"zram0/io_stat"):path.unlink()
    item=native("pressure",proc,psi,net,block)
    assert item["status"]=="unavailable"
    print(json.dumps(item,separators=(",",":")))
print(f"PASS {count} shell/C comparisons and two populated/missing pressure source sweeps",file=sys.stderr)
