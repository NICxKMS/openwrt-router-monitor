#!/usr/bin/env python3
"""Matched five-tier rollup churn benchmark, disposable socket-only PG17.

Uses identical accepted observations for each layout. Excludes receipt
creation/authentication/billing from the timed phase; prior sustained
mixed-ingest benchmark measures those costs. No hosted database access.
"""
import hashlib
import importlib.util
import json
import re
import statistics
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('races', ROOT / 'tests/database/v2-postgres-races.py')
races = importlib.util.module_from_spec(spec)
spec.loader.exec_module(races)
H = races.PostgreSQLRaces
TABLE = 'monitor_v2.metric_rollups'
MINUTES = 1440

def stats(h):
    return json.loads(h.sql(f"""select jsonb_build_object(
        'inserts',n_tup_ins,'updates',n_tup_upd,'hot',n_tup_hot_upd,
        'dead',n_dead_tup,'live',n_live_tup,'autovacuum',autovacuum_count,
        'autoanalyze',autoanalyze_count,'bytes',pg_total_relation_size('{TABLE}'),
        'heap_bytes',pg_relation_size('{TABLE}'),'index_bytes',pg_indexes_size('{TABLE}'))
        from pg_stat_user_tables where relid='{TABLE}'::regclass""",role=False))

def run():
    try:
        H.setUpClass()
        h=H();h.setUp()
        d=races.literal(h.device)
        pk=h.sql(f'select active_producer_key from monitor_v2.device_live where device_id={d}')
        # Day-aligned fixed fixture, six core interval observations and one
        # of each other family per receipt. All quantities are deterministic.
        rich=[
            {'memory_activity':{'psi':[{'resource':'memory','scope':'some','avg10':4},{'resource':'memory','scope':'full','avg10':2}]}},
            {'connectivity':{'ipv4':{'available':True,'reachable':True,'latency_ms':8}}},
            {'wifi':{'available':True,'radios':[{'stations_available':True,'signal_avg_dbm':-45,'survey':{'window_s':30,'interval_busy_pct':25}}]}},
            {'qdisc_status':'observed','qdiscs':[{'kind':'cake','max_tin_peak_delay_ms':3,'max_tin_avg_delay_ms':1}]},
            {'firewall':{'conntrack_count':64,'conntrack_max':1024}}]
        details=races.literal(json.dumps(rich))
        h.sql(f"""insert into monitor_v2.receipts(device_id,producer_key,batch_id,fingerprint,disposition,received_at)
          select {d},{pk},gen_random_uuid(),decode(repeat('ab',32),'hex'),'{{}}',date_trunc('day',now(),'UTC')-interval '1 day'+i*interval '1 minute'
          from generate_series(1,{MINUTES}) i;
          insert into monitor_v2.observation_blocks(id,first_effective_at,last_effective_at,items)
          select id,received_at-interval '1 minute',received_at,{details}::jsonb
          from monitor_v2.receipts where device_id={d};
          insert into monitor_v2.observations(producer_key,stream_id,seq,source_ms,effective_at,receipt_key,policy_revision,
          interval_start_ms,cpu_pct,load1,mem_total_kb,mem_available_kb,temp_c,clock_quality,status,detail_offset,fingerprint,rx_bytes_delta,tx_bytes_delta)
          select {pk},s,(id*10+j),id*60000+j*10000,received_at-(7-j)*interval '10 seconds',id,1,
          case when s in(1,3) then id*60000+j*10000-10000 end,
          case when s=1 then (j*5)::float8 end,case when s=1 then 1::float8 end,
          case when s=2 then 1024 end,case when s=2 then 512 end,case when s=5 then 42 end,
          1,1,case s when 4 then 0 when 6 then 1 when 7 then 2 when 8 then 3 when 12 then 4 end,
          decode(repeat('cd',32),'hex'),case when s=3 then 9007199254740993::numeric end,case when s=3 then 17 end
          from monitor_v2.receipts cross join unnest(array[1,2,3,4,5,6,7,8,12]) s
          cross join lateral generate_series(1,case when s in(1,2,3) then 6 else 1 end) j
          where device_id={d}""",role=False)
        ids=h.sql(f'select id from monitor_v2.receipts where device_id={d} order by id').splitlines()
        assert len(ids)==MINUTES
        rows=int(h.sql('select count(*) from monitor_v2.observations'))
        assert rows==MINUTES*24
        baseline_digest=None
        results=[]
        # Counterbalanced order, default vs reserved update space, under
        # default autovacuum and a short nap to exercise timely autovacuum.
        for fill,nap in [(100,60),(80,60),(80,60),(100,60),(80,1),(100,1)]:
            h.sql(f"truncate {TABLE};alter table {TABLE} set(fillfactor={fill});select pg_stat_reset_single_table_counters('{TABLE}'::regclass)",role=False)
            h.sql(f"alter system set autovacuum_naptime='{nap}s'",role=False)
            h.sql('select pg_reload_conf()',role=False)
            time.sleep(.15)
            h.sql('checkpoint',role=False)
            before=h.sql('select pg_current_wal_insert_lsn()')
            start=time.monotonic()
            commands=['set role service_role;','\\timing on']+[f'select monitor_v2.accumulate_rollups({d},{i});' for i in ids]+['\\timing off','reset role;select pg_stat_force_next_flush();']
            r=subprocess.run(h.command,input='\n'.join(commands)+'\n',text=True,capture_output=True,env=h.env,check=True,timeout=180)
            elapsed=time.monotonic()-start
            ms=[float(x) for x in re.findall(r'Time: ([\d.]+) ms',r.stdout)]
            assert len(ms)==MINUTES,len(ms)
            wal=int(h.sql(f"select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'{before}')::bigint"))
            pre=stats(h)
            # Full fields, not just counts; independent expectation for
            # exact bytes and duration, and every tier/family count.
            actual=json.loads(h.sql(f"""select jsonb_agg(to_jsonb(t) order by stream_id,resolution,bucket)
                from {TABLE} t"""))
            digest=hashlib.sha256(json.dumps(actual,sort_keys=True).encode()).hexdigest()
            if baseline_digest is None:baseline_digest=digest
            assert digest==baseline_digest
            totals=json.loads(h.sql(f"""select jsonb_agg(to_jsonb(x)) from
                (select stream_id,resolution,sum(sample_count) n,sum(valid_status_count) valid,
                sum(rx_sum)::text rx,sum(tx_sum)::text tx,sum(cpu_duration_ms) cpu_ms,
                sum(rx_interval_ms) rx_ms,sum(gauge_count) gauges,sum(secondary_count) secondary
                from {TABLE} group by stream_id,resolution order by stream_id,resolution)x"""))
            assert len(totals)==45
            for t in totals:
                sc=t['stream_id'];n=MINUTES*(6 if sc in (1,2,3) else 1)
                assert t['n']==t['valid']==n
                assert int(t['rx'])==(n*9007199254740993 if sc==3 else 0)
                assert int(t['tx'])==(n*17 if sc==3 else 0)
                assert t['cpu_ms']==(n*10000 if sc==1 else 0)
                assert t['rx_ms']==(n*10000 if sc==3 else 0)
                assert t['gauges']==(0 if sc==3 else n)
            start=time.monotonic()
            h.sql(f'vacuum (analyze) {TABLE}',role=False)
            vacuum_ms=(time.monotonic()-start)*1000
            post=stats(h)
            result=dict(fillfactor=fill,autovacuum_naptime_s=nap,minutes=MINUTES,observations=rows,
                rows=len(actual),wall_s=round(elapsed,3),transaction_p50_ms=statistics.median(ms),
                transaction_p95_ms=sorted(ms)[int(.95*len(ms))],wal_bytes=wal,before_vacuum=pre,
                after_vacuum=post,vacuum_ms=round(vacuum_ms,2),digest=digest)
            print(json.dumps(result),flush=True);results.append(result)
        # Real row-lock contention on a shared daily/monthly bucket.
        # The holder rolls back; the disposable database is then destroyed. Do not
        # interpret this deliberate held transaction as production latency.
        start=time.monotonic();wait=[]
        def measured(app):
            wait.append(round((time.monotonic()-start)*1000,2))
        h.race(f'select monitor_v2.accumulate_rollups({d},{ids[0]})',
               f'select monitor_v2.accumulate_rollups({d},{ids[1]})',before_release=measured,rollback=True)
        print(json.dumps({'forced_lock_observed_ms':wait[0],'race_total_ms':round((time.monotonic()-start)*1000,2),
            'exact_matched_digest':baseline_digest,'variants':len(results)}),flush=True)
    finally:
        H.doClassCleanups()

if __name__=='__main__':
    run()
