#!/usr/bin/env python3
"""Lossless telemetry upload sizing; optional explicitly authorized SSH gzip test."""
import argparse
import gzip
import json
from pathlib import Path
import statistics
import subprocess
import time


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sample',type=Path,help='Host fixture from tests/router/export_sample.py')
    parser.add_argument('--router',help='Optional SSH destination; sends only host fixture over stdin')
    args=parser.parse_args()
    sample=json.loads(args.sample.read_text())
    compact_keys=('cpu','cpu_uptime_s','meminfo','cadence','router_timezone')
    base=dict(sample,detail={k:sample['detail'][k] for k in compact_keys if k in sample['detail']})
    for label,rich in [('base',0),('mixed',1),('rich',3)]:
        samples=[]
        for i in range(6):
            source=sample if i<rich else base
            row=dict(source,seq=i+1,uptime_s=1000+i*10)
            samples.append(row)
        body=json.dumps({'schema_version':1,'device_id':'11111111-1111-4111-8111-111111111111','boot_id':'22222222-2222-4222-8222-222222222222','batch_id':'33333333-3333-4333-8333-333333333333','clock_synced':False,'sent_at':None,'samples':samples,'logs':[]},separators=(',',':')).encode()
        assert len(body)<=80*1024
        cmd=['gzip','-c'] if not args.router else ['ssh','-o','BatchMode=yes','-o','ConnectTimeout=5',args.router,'gzip -c']
        results=[]
        for _ in range(5):
            start=time.perf_counter()
            try:
                packed=subprocess.check_output(cmd,input=body,timeout=15)
            except subprocess.TimeoutExpired:
                raise SystemExit(f'{label}: gzip measurement timed out; no result for this fixture') from None
            results.append((time.perf_counter()-start)*1000)
            assert gzip.decompress(packed)==body
        print(json.dumps({'fixture':label,'plain_bytes':len(body),'gzip_bytes':len(packed),'reduction_pct':round(100*(1-len(packed)/len(body)),2),'host_or_ssh_wall_ms':round(statistics.median(results),2),'runs':5}))


if __name__=='__main__':
    main()
