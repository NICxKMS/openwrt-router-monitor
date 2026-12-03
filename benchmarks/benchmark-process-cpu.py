#!/usr/bin/env python3
"""Compare bounded task CPU collection against a trusted local revision."""
import argparse
import json
import os
from pathlib import Path
import statistics
import subprocess
import tempfile
import sys
import time

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests/router'))
from historical_collectors import PREFIX, materialize_library


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline')
    parser.add_argument('--runs',type=int,default=20)
    args=parser.parse_args()
    if not 1<=args.runs<=100:
        parser.error('--runs must be 1–100')
    old=subprocess.check_output(['git','show',f'{args.baseline}:{PREFIX}process-cpu.awk'],cwd=ROOT)
    shell=[os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['sh']
    baseline=""". "$LIB/collectors.sh"
timeout 3 cat "$PROC/stat" "$PROC/"[0-9]*/stat 2>/dev/null | head -c 262144 |
awk -v state="$STATE/process-cpu.previous" -f "$STATE/old.awk" | sort -nr | head -n 8 > "$STATE/process-cpu.input"
mv "$STATE/process-cpu.previous.new" "$STATE/process-cpu.previous"
"""
    optimized='. "$LIB/collectors.sh";collect_process_cpu "$PROC"'
    for count in (64,256,512):
        with tempfile.TemporaryDirectory() as d:
            state=Path(d);LIB=materialize_library(ROOT,state/'reference');proc=state/'proc';proc.mkdir()
            (state/'old.awk').write_bytes(old)
            (proc/'stat').write_text('cpu 10000 0 5000 21000 0 0 0 0\n'+'cpu0 2500 0 1250 5250 0 0 0 0\n'*4+'intr '+'0 '*1000+'\n')
            prior=['cpu 35000']
            for pid in range(100,100+count):
                folder=proc/str(pid);folder.mkdir()
                fields=['S']+['0']*49
                fields[11]=str(100+(pid%53));fields[19]='123'
                (folder/'stat').write_text(f'{pid} (task{pid}) '+' '.join(fields)+'\n')
                prior.append(f'{pid} 123 100')
            previous='\n'.join(prior)+'\n'
            env=dict(os.environ,STATE=d,LIB=str(LIB),PROC=str(proc),LC_ALL='C')
            times={'old':[],'new':[]}
            for i in range(args.runs):
                outputs={}
                for variant in ('old','new') if i%2==0 else ('new','old'):
                    (state/'process-cpu.previous').write_text(previous)
                    start=time.perf_counter()
                    subprocess.run(shell+['-c',baseline if variant=='old' else optimized],env=env,check=True,capture_output=True,timeout=10)
                    times[variant].append((time.perf_counter()-start)*1000)
                    outputs[variant]=((state/'process-cpu.input').read_bytes(),(state/'process-cpu.previous').read_bytes())
                if outputs['old']!=outputs['new']:
                    raise AssertionError('Ranked tasks or baseline differ')
            print(json.dumps({'tasks':count,'runs':args.runs,**{k+'_median_ms':round(statistics.median(v),2) for k,v in times.items()}}))


if __name__=='__main__':
    main()
