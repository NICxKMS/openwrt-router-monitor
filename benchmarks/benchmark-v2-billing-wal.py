#!/usr/bin/env python3
"""Measure native PostgreSQL billing write churn, WAL and vacuum allocation.
Only a disposable socket-only PostgreSQL cluster is used. Simulated time
advances in historical timestamps, not server time. This is a billing-only
benchmark, not the total ingest workload or hosted resource estimate.
"""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('races', ROOT / 'tests/database/v2-postgres-races.py')
races = importlib.util.module_from_spec(spec)
spec.loader.exec_module(races)
Harness = races.PostgreSQLRaces

def run(minutes=360):
    if not 10 <= minutes <= 1440:
        raise ValueError('minutes must be 10–1440')
    try:
        Harness.setUpClass()
        h = Harness()
        for scopes in [('combined',), ('combined','wan','usbwan')]:
            device, boot = str(uuid.uuid4()), str(uuid.uuid4())
            owner = str(uuid.uuid4())
            h.sql("insert into auth.users values ('%s'); insert into monitor_v2.devices values ('%s','%s','billing benchmark')" % (owner,device,owner),role=False)
            # Use a common 15-minute alignment and keep all samples historical.
            anchor = h.sql("select date_trunc('day',now())-interval '2 days'")
            h.sql("checkpoint",role=False)
            before = h.sql("select pg_current_wal_insert_lsn()")
            # Separate committed transactions, as on the real ingest path.
            # Intentionally exclude authentication, raw observations, rollups
            # and transport. No external database or router is contacted.
            lines = []
            for minute in range(minutes):
                lines.append('begin;')
                for i in range(6):
                    start=(minute*6+i)*10000
                    end=start+10000
                    values={s:dict(rx_bytes_delta=3000 if s=='combined' else 2000 if s=='wan' else 1000,
                                   tx_bytes_delta=900 if s=='combined' else 600 if s=='wan' else 300) for s in scopes}
                    lines.append("select monitor_v2.account_traffic_scopes('%s','%s',%d,%d,'%s'::jsonb,'%s'::timestamptz+%d*interval '1 millisecond','%s'::timestamptz+%d*interval '1 millisecond',now());" % (device,boot,start,end,json.dumps(values),anchor,start,anchor,end))
                lines.append('commit;')
            start_time=time.monotonic()
            subprocess.run(h.command,input='set role service_role;\n'+'\n'.join(lines),text=True,env=h.env,stdout=subprocess.DEVNULL,check=True,timeout=180)
            elapsed=time.monotonic()-start_time
            wal=int(h.sql("select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'%s')::bigint" % before))
            def allocation():
                return int(h.sql("select pg_total_relation_size('monitor_v2.traffic_bucket_sets')+pg_total_relation_size('monitor_v2.traffic_boundary')+pg_total_relation_size('monitor_v2.traffic_unallocated')"))
            pre=allocation()
            rows=json.loads(h.sql("select coalesce(jsonb_object_agg(scope,jsonb_build_object('rows',rows,'rx',rx,'tx',tx,'coverage_ms',coverage_ms)),'{}'::jsonb) from (select scope,count(*) rows,sum(rx_bytes) rx,sum(tx_bytes) tx,sum(rx_covered_ms) coverage_ms from monitor_v2.traffic_buckets where device_id='%s' group by scope) s" % device))
            assert set(rows)==set(scopes),(rows,scopes)
            for scope,values in rows.items():
                expected=3000 if scope=='combined' else (2000 if scope=='wan' else 1000)
                assert int(values['rx'])==minutes*6*expected,rows
                assert int(values['coverage_ms'])==minutes*60000,rows
            h.sql("vacuum (analyze) monitor_v2.traffic_bucket_sets",role=False)
            post=allocation()
            print(json.dumps(dict(scopes=scopes,minutes=minutes,transactions=minutes,interval_calls=minutes*6,logical_scope_updates=minutes*6*len(scopes),elapsed_s=round(elapsed,3),wal_bytes=wal,allocated_before_vacuum=pre,allocated_after_vacuum=post,rows=rows)),flush=True)
            h.sql("truncate monitor_v2.traffic_bucket_sets,monitor_v2.traffic_boundary,monitor_v2.traffic_unallocated",role=False)
    finally:
        Harness.doClassCleanups()

if __name__=='__main__':
    import sys
    run(int(sys.argv[1]) if len(sys.argv)>1 else 360)
