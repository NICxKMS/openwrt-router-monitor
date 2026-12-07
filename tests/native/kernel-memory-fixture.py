"""Kernel-shaped fixture and retained AWK comparison, no router access."""
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

repo=Path(sys.argv[1]); cmd=sys.argv[2:]
lib=repo/"openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry"
def awk(file,source,**args):
    opts=[x for k,v in args.items() for x in ("-v",f"{k}={v}")]
    return subprocess.check_output(["awk",*opts,"-f",str(lib/file),str(source)],text=True,timeout=5).splitlines()
with tempfile.TemporaryDirectory(prefix="nicx-kmem-") as tmp:
    root=Path(tmp);proc=root/"proc";block=root/"block";dt=root/"dt"
    for p in (proc,block,dt,proc/"self",proc/"self"/"net",block/"zram0",dt/"memory@40000000",dt/"reserved-memory",dt/"reserved-memory"/"wifi@50000000",dt/"reserved-memory"/"wifi@51000000"):p.mkdir()
    (proc/"net").symlink_to("self/net",target_is_directory=True)
    mem={"MemTotal":444272,"MemAvailable":100000,"MemFree":10000,"AnonPages":100000,"Shmem":10000,"Cached":110000,"Buffers":5000,"Slab":60000,"SReclaimable":10000,"SUnreclaim":50000,"KReclaimable":20000,"KernelStack":3000,"ShadowCallStack":50,"PageTables":1000,"SecPageTables":0,"Percpu":300,"Hugetlb":0,"Active":50000,"Inactive":10000,"SwapTotal":221180,"SwapFree":0,"VmallocUsed":30000}
    (proc/"meminfo").write_text("".join(f"{k}: {v} kB\n" for k,v in mem.items()))
    (proc/"zoneinfo").write_text("Node 0, zone Normal\n  pages free 10\n        min 1\n        low 2\n        high 3\n        spanned 100\n        present 95\n        managed 90\n")
    (proc/"buddyinfo").write_text("Node 0, zone Normal 1 0 3 0 0\n")
    (proc/"slabinfo").write_text("slabinfo - version: 2.1\nfoo 10 20 64 64 1 : tunables 0 0 0 : slabdata 1 2 0\nbar 1 2 128 32 4 : tunables 0 0 0 : slabdata 1 4 0\n")
    (proc/"allocinfo").write_text("allocinfo - version: 2.0\n1000 5 net/core/skbuff.c:12\n2000 6 mm/page_alloc.c:5 accurate:no\n3000 7 drivers/net/foo.c:1\n")
    (proc/"net"/"sockstat").write_text("sockets: used 15\nTCP: inuse 1 orphan 0 tw 2 alloc 3 mem 4\nUDP: inuse 2 mem 0\n")
    (block/"zram0"/"mm_stat").write_text("200000 100000 150000 0 200000 5 1 2 3\n")
    for p in (dt,dt/"reserved-memory"):
        (p/"#address-cells").write_bytes(struct.pack(">I",2));(p/"#size-cells").write_bytes(struct.pack(">I",2))
    memory=dt/"memory@40000000"
    (memory/"device_type").write_bytes(b"memory\0")
    (memory/"reg").write_bytes(struct.pack(">QQ",0x40000000,512*1024**2))
    for i,name in enumerate(("wifi@50000000","wifi@51000000")):
        d=dt/"reserved-memory"/name
        (d/"reg").write_bytes(struct.pack(">QQ",0x50000000+i*0x1000000,0x1000000))
        (d/("no-map" if not i else "reusable")).touch()
    def capture():
        rows=[json.loads(l) for l in subprocess.check_output([*cmd,str(proc),str(block),str(dt)],text=True,timeout=10).splitlines()]
        assert len(rows)==2
        return rows
    rows=capture();m=rows[0]["detail"]["memory"]
    for family in ("accounting","kernel"):
        expected=dict((k,int(v)) for k,v in (line.split() for line in awk("memory.awk",proc/"meminfo",mode=family)))
        assert m[f"{family}_kb"]==expected,(m[f"{family}_kb"],expected)
    assert m["swap"]=={"total_kb":221180,"free_kb":0}
    assert m["zram"]==[{"name":"zram0","original_bytes":200000,"compressed_bytes":100000,"allocated_bytes":150000,"limit_bytes":0,"peak_bytes":200000}]
    assert m["zones"]==[{"zone":"0_Normal","free":10,"min":1,"low":2,"high":3,"spanned":100,"present":95,"managed":90}]
    assert m["free_blocks"]==[{"zone":"0_Normal","largest_order":2,"blocks_by_order":[1,0,3,0,0]}]
    for kind,filename in (("slab","slabinfo"),("allocinfo","allocinfo")):
        values=[]
        for line in awk("memory-detail.awk",proc/filename,mode=kind,page_kb=m["page_kb"]):
            size,count,name=line.split()
            values.append({"name":name,"allocated_bytes":int(size),("active_object_bytes" if kind=="slab" else "allocations"):int(count) if kind=="slab" else count})
        assert m[kind]==values,(m[kind],values)
    assert m["sockets"]["TCP"]["orphan"]==0 and m["sockets"]["UDP"]["mem"]==0
    assert m["dt_ram_bytes"]==512*1024**2
    expected_ids={"reservation-"+hashlib.sha256(("a"*64+":reservation:"+name+":"+"a"*64).encode()).hexdigest()[:16] for name in ("wifi@50000000","wifi@51000000")}
    assert {x["id"] for x in m["reservations"]}==expected_ids
    assert all(x["name"]=="wifi" and x["bytes"]==16777216 for x in m["reservations"])
    assert "50000000" not in json.dumps(rows) and "51000000" not in json.dumps(rows)
    assert rows[0]["detail"]["diagnostic_uptime_s"]==1
    assert rows[0]["detail"]["memory_uptime_s"]==1.002
    no_salt=json.loads(subprocess.check_output([*cmd,str(proc),str(block),str(dt),"no-salt"],text=True,timeout=10).splitlines()[0])
    assert all(x["name"]=="wifi" and "id" not in x for x in no_salt["detail"]["memory"]["reservations"])
    assert "50000000" not in json.dumps(no_salt) and "51000000" not in json.dumps(no_salt)
    for r in rows:print(json.dumps(r,separators=(",",":")))
    # A Linux-shaped socket snapshot may include fewer fields per protocol;
    # the native C parser must retain real zero and nonzero values without
    # filling counters omitted by the kernel. No physical JIDU claim.
    sock=proc/"net"/"sockstat"
    source={"used":15,
      "TCP":{"inuse":1,"orphan":0,"tw":2,"alloc":3,"mem":4},
      "UDP":{"inuse":2,"mem":0},"UDPLITE":{"inuse":1},
      "RAW":{"inuse":0},"FRAG":{"inuse":1,"memory":4}}
    sock.write_text("sockets: used 15\nTCP: inuse 1 orphan 0 tw 2 alloc 3 mem 4\n"
                    "UDP: inuse 2 mem 0\nUDPLITE: inuse 1\nRAW: inuse 0\n"
                    "FRAG: inuse 1 memory 4\n")
    rows=capture();m=rows[0]["detail"]["memory"]
    assert m["sockets"]==source,(m["sockets"],source)
    assert rows[0]["stream"]=="hardware" and rows[0]["status"]=="partial"
    for r in rows:print(json.dumps(r,separators=(",",":")))
    # Kernel may expose NO socket source; it must remain missing, not turn
    # into zero, while independent memory, zones and zram remain intact.
    sock.unlink()
    rows=capture();m=rows[0]["detail"]["memory"]
    assert m["sockets"]=={} and m["swap"]=={"total_kb":221180,"free_kb":0}
    for r in rows:print(json.dumps(r,separators=(",",":")))
    # A malformed numeric socket counter invalidates only that independent
    # source family; it must never poison unrelated valid memory counters.
    sock.write_text("sockets: used 15\nTCP: inuse broken orphan 0\n")
    rows=capture();m=rows[0]["detail"]["memory"]
    assert m["sockets"]=={} and m["swap"]["total_kb"]==221180
    for r in rows:print(json.dumps(r,separators=(",",":")))
    # Broken/duplicate counters must not produce fake healthy zeros; other families survive.
    (proc/"meminfo").write_text("MemTotal: 1 kB\nMemTotal: 2 kB\n")
    (proc/"buddyinfo").write_text("Node 0, zone Normal 18446744073709551616\n")
    (proc/"slabinfo").write_text("invalid header\n")
    (proc/"allocinfo").write_text("invalid header\n")
    rows=capture();m=rows[0]["detail"]["memory"]
    assert m["accounting_kb"]=={} and m["kernel_kb"]=={} and m["free_blocks"]==[] and "slab" not in m and "allocinfo" not in m
    for r in rows:print(json.dumps(r,separators=(",",":")))
print("PASS kernel memory shell oracle, native Linux-shaped 5-family socket zero/positive, absent/malformed socket source preserving independent swap, privacy and numeric memory",file=sys.stderr)
