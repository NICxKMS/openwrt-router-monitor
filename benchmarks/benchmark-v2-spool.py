#!/usr/bin/env python3
"""Compare historical shell V2 batch sealing/queue trimming against a trusted git revision.

Host synthetic spool, actual shell functions. Does not benchmark collection,
network, RAM on the physical router, or cloud throughput.
"""
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import time

ROOT=Path(__file__).resolve().parents[1]
REL='openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry'
sys.path.insert(0, str(ROOT / 'tests/router'))
from historical_collectors import materialize_library
if len(sys.argv)<2:raise SystemExit('Usage: benchmark-v2-spool.py TRUSTED_BASELINE [runs]')
try:previous=subprocess.check_output(['git','rev-parse','--verify','--end-of-options',sys.argv[1]+'^{commit}'],cwd=ROOT,text=True,stderr=subprocess.DEVNULL,timeout=10).strip()
except subprocess.CalledProcessError:raise SystemExit('Baseline commit unavailable; supply a trusted local commit')
runs=int(sys.argv[2]) if len(sys.argv)>2 else 20
shell=[os.environ['NICX_BUSYBOX'],'ash'] if os.getenv('NICX_BUSYBOX') else ['bash','--posix']
staging=Path(os.environ['NICX_TEST_STAGING'])
env=dict(os.environ,NICX_AGENT_LIBRARY_ONLY='1',NICX_JSHN=str(staging/'share/libubox/jshn.sh'),PATH=str(staging/'bin')+':'+os.environ['PATH'],LD_LIBRARY_PATH=str(staging/'lib'),LC_ALL='C')

with tempfile.TemporaryDirectory() as d:
    state=Path(d)
    LIB=materialize_library(ROOT,state/'reference')
    env['NICX_LIB']=str(LIB)
    old=state/'old.sh'
    old.write_bytes(subprocess.check_output(['git','show',previous+':'+REL+'/agent-v2.sh'],cwd=ROOT))
    env['NICX_STATE']=d
    spool=state/'spool';spool.mkdir()
    limits=state/'limits'
    limits.write_text('cpu 60000 12 4096 k\nmemory 60000 12 1024 k\ntraffic 60000 12 4096 a\nwifi 120000 8 12288 n\nhardware 300000 4 12288 o\n')
    fixture={}
    sequence=0
    for stream,n,kind,size in [('traffic',6,'a',500),('cpu',6,'k',500),('memory',6,'k',200),('wifi',4,'n',2000),('hardware',2,'o',2000)]:
        for i in range(n):
            sequence+=1
            name=f'{sequence:013d}.{stream}.{300000:013d}.{kind}'
            fixture[name]=json.dumps({'stream':stream,'seq':sequence,'source_ms':i*10000,'detail':{'fixture':'x'*size}},separators=(',',':'))+'\n'
    def reset(files):
        for p in spool.iterdir(): p.unlink()
        for name,body in files.items(): (spool/name).write_text(body)
        for name in ['pending','pending.new','selected','selected.new','lost','lost.new','coverage.tsv','coverage.new','coverage-delta']:
            (state/name).unlink(missing_ok=True)
    def run(which,body):
        path=old if which=='old' else LIB/'agent-v2.sh'
        command='. "$1"; shift; device_id=00000000-0000-4000-8000-000000000001; boot_id=00000000-0000-4000-8000-000000000002; producer_id=00000000-0000-4000-8000-000000000003; now_ms=300000; '+body
        start=time.perf_counter()
        subprocess.run(shell+['-c',command,'bench',str(path)],env=env,check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,timeout=60)
        return (time.perf_counter()-start)*1000
    def seal():
        results={}
        timings={'old':[],'new':[]}
        for i in range(runs+2):
            for which in (['old','new'] if i%2==0 else ['new','old']):
                reset(fixture)
                elapsed=run(which,'v2_seal')
                items=json.loads((state/'pending').read_text())['items']
                assert len(items)==len(fixture)
                results[which]=sorted(items,key=lambda x:x['seq'])
                if i>=2: timings[which].append(elapsed)
            assert results['old']==results['new']
        return {k:round(statistics.median(v),3) for k,v in timings.items()}
    def trim():
        files={f'{i:013d}.wifi.{300000:013d}.n':'{}\n' for i in range(1,121)}
        reset(files)
        allocation=int(subprocess.check_output(['du','-sk',str(spool)]).split()[0])*1024
        limit=allocation//2
        times={'old':[],'new':[]}
        count=0
        for i in range(runs+2):
            remaining={}
            for which in (['old','new'] if i%2==0 else ['new','old']):
                reset(files)
                elapsed=run(which,f'queue_limit={limit};v2_trim')
                remaining[which]=sorted(p.name for p in spool.iterdir())
                count=int((state/'lost').read_text()) if (state/'lost').exists() else int(subprocess.check_output(shell+['-c','. "$NICX_LIB/agent-v2.sh";v2_total_loss'],env=env,timeout=60).strip())
                assert count==120-len(remaining[which])
                if i>=2:times[which].append(elapsed)
            assert remaining['old']==remaining['new']
        return {'removed':count,'median_ms':{k:round(statistics.median(v),3) for k,v in times.items()}}
    print(json.dumps({'runs':runs,'seal_records':len(fixture),'seal_median_ms':seal(),'trim':trim()},indent=2))
