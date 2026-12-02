#!/usr/bin/env python3
"""Bounded V2 wall-coverage storage and owner-query benchmark.

Uses only the disposable, socket-only native PostgreSQL test fixture.
No production URL or credentials accepted. Static relation allocation,
not steady-state WAL, autovacuum, ingest churn or provider quota evidence.
"""
import importlib.util
import json
from pathlib import Path
import statistics
import time

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    'pg_fixture', ROOT / 'tests/database/v2-postgres-races.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
cluster = fixture.PostgreSQLRaces

def run():
    cluster.setUpClass()
    device, owner = fixture.uid(), fixture.uid()
    lit = fixture.literal
    cluster.sql(f"insert into auth.users values({lit(owner)});"
                f"insert into monitor_v2.devices values({lit(device)},{lit(owner)},'synthetic coverage benchmark')", role=False)
    for name, spans in (
        ('empty', "'{}'::int4multirange"),
        ('contiguous', "int4multirange(int4range(0,900000))"),
        ('fragmented_16', "(select range_agg(int4range(i*40000,i*40000+20000)) from generate_series(0,15) i)"),
    ):
        cluster.sql('truncate monitor_v2.traffic_buckets', role=False)
        start = time.perf_counter()
        cluster.sql(f"""
insert into monitor_v2.traffic_buckets(device_id,bucket,scope,rx_bytes,tx_bytes,rx_count,tx_count,rx_covered_ms,tx_covered_ms,rx_wall,tx_wall)
select {lit(device)}, t, scope, 1000000,100000,90,90,900000,900000,{spans},{spans}
from generate_series(date_trunc('day',now())-interval '400 days',date_trunc('day',now())-interval '15 minutes',interval '15 minutes') t
cross join unnest(array['combined','wan','usbwan']) scope
""")
        insert_ms = (time.perf_counter()-start)*1000
        cluster.sql('vacuum (analyze) monitor_v2.traffic_buckets', role=False)
        size=json.loads(cluster.sql("""select jsonb_build_object('rows',count(*),'table_bytes',pg_relation_size('monitor_v2.traffic_buckets'),'total_bytes',pg_total_relation_size('monitor_v2.traffic_buckets')) from monitor_v2.traffic_buckets"""))
        timings={}
        for days in (30,400):
            samples=[]
            for _ in range(5):
                started=time.perf_counter()
                result=json.loads(cluster.sql(f"set role authenticated;set request.jwt.claim.sub={lit(owner)};select monitor_v2.traffic_summary({lit(device)},date_trunc('day',now())-interval '{days} days',date_trunc('day',now()),'combined')", role=False))
                samples.append((time.perf_counter()-started)*1000)
                assert int(result['wall_coverage']['elapsed_ms'])==days*86400000
                expected={'empty':0,'contiguous':days*86400000,'fragmented_16':days*96*320000}[name]
                assert int(result['wall_coverage']['rx_observed_wall_ms'])==expected
                assert int(result['rx_bytes_exact'])==days*96*1000000
            timings[str(days)]=round(statistics.median(samples),2)
        print(json.dumps({'scenario':name,**size,'insert_ms':round(insert_ms,2),'median_owner_query_ms_including_psql':timings}),flush=True)

if __name__=='__main__':
    try:
        run()
    finally:
        cluster.doClassCleanups()
