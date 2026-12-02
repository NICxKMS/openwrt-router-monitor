#!/usr/bin/env python3
"""Accelerated mixed native PostgreSQL workload with real committed batches.

Uses the existing disposable socket-only cluster. No DB URL, live credentials
or hosted service. Receipt aging and rate-window resets are fixture mutations;
WAL includes them, and this is not a wall-clock soak or provider quota test.
"""
import argparse
from collections import Counter
import importlib.util
import json
from pathlib import Path
import re
import statistics
import subprocess
import time
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('fixture', ROOT / 'tests/database/v2-postgres-races.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
H = fixture.PostgreSQLRaces
lit, rpc = fixture.literal, fixture.rpc


def workload(minutes, path, age, uplinks):
    result = subprocess.run(['node', '--import', 'tsx', 'benchmarks/benchmark-v2-ingest.ts',
                             str(minutes), str(path), '--emit-only', f'--uplinks={uplinks}', f'--age-days={age}'],
                            cwd=ROOT, check=True, capture_output=True, text=True, timeout=180)
    rows = [json.loads(line) for line in result.stdout.splitlines()]
    assert rows[0]['type'] == 'workload'
    return rows[0], rows[1:]


def run_sql(lines, role=True):
    result = subprocess.run(H.command, input=('set role service_role;\n' if role else '')+'\n'.join(lines)+'\n',
                            env=H.env, text=True, capture_output=True, timeout=300)
    if result.returncode:
        raise RuntimeError(result.stderr[-2000:])
    return result.stdout.splitlines()


def measured(lines, role=True):
    output = run_sql(lines, role)
    durations = [float(m.group(1)) for line in output if (m:=re.fullmatch(r'Time: ([0-9.]+) ms.*',line))]
    replies = [json.loads(line) for line in output if line.startswith('{')]
    assert len(replies)==len(durations),output[:3]
    return replies,{'count':len(durations),'median_ms':round(statistics.median(durations),3),
                    'p95_ms':round(sorted(durations)[min(len(durations)-1,int(len(durations)*.95))],3)}


def lsn():
    return H.sql('select pg_current_wal_insert_lsn()')


def wal(before):
    return int(H.sql(f'select pg_wal_lsn_diff(pg_current_wal_insert_lsn(),{lit(before)})::bigint'))


def allocation():
    rows=json.loads(H.sql("""select jsonb_agg(jsonb_build_object(
      'table',c.relname,'heap',pg_relation_size(c.oid),'indexes',pg_indexes_size(c.oid),
      'toast',case when c.reltoastrelid<>0 then pg_total_relation_size(c.reltoastrelid) else 0 end,
      'total',pg_total_relation_size(c.oid)) order by pg_total_relation_size(c.oid) desc)
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='monitor_v2' and c.relkind='r'"""))
    return {'total':sum(x['total'] for x in rows),'relations':rows,
            'wal_retained_bytes':int(H.sql('select coalesce(sum(size),0) from pg_ls_waldir()',role=False))}


def counts():
    tables=('observations','receipts','observation_blocks','metric_rollups','traffic_buckets',
            'traffic_boundary','structural_versions','producers','boot_anchors')
    return {t:int(H.sql('select count(*) from monitor_v2.'+t)) for t in tables}


def ingest(batch, token):
    return rpc('ingest', token, json.dumps(batch,separators=(',',':')))


def reclaim(device):
    start=time.monotonic()
    total=Counter()
    for _ in range(100):
        result=json.loads(H.sql(rpc('maintenance')))
        assert not result['busy'] and result['device_id']==device
        total.update(result['reclaim'])
        if not any(result['reclaim'].values()):
            return dict(total),round((time.monotonic()-start)*1000,3)
    raise AssertionError('reclaim did not converge')


def owner_query(owner, query, repeats=7):
    replies,stats=measured(['set role authenticated;',f'set request.jwt.claim.sub={lit(owner)};',
                             r'\timing on']+[query+';']*repeats,role=False)
    assert len(replies)==repeats
    stats['json_response_bytes']=len(json.dumps(replies[0],separators=(',',':')).encode())
    return replies[0],stats


def retained_detail():
    return json.loads(H.sql("""select jsonb_build_object(
      'nonnull_slots',count(*) filter(where e.item<>'null'::jsonb),
      'unreferenced_nonnull_slots',count(*) filter(where e.item<>'null'::jsonb and o.block_key is null),
      'unreferenced_json_bytes',coalesce(sum(octet_length(e.item::text)) filter(where e.item<>'null'::jsonb and o.block_key is null),0))
      from monitor_v2.observation_blocks b cross join lateral jsonb_array_elements(b.items) with ordinality e(item,ordinal)
      left join monitor_v2.observations o on o.block_key=b.id and o.detail_offset=e.ordinal-1"""))


def run(args,cohorts,label):
    device,owner,token=(cohorts[0][0][x] for x in ('device','owner','token'))
    expected={s:[0,0] for s in ('combined','wan','usbwan')[:args.uplinks+1]}
    try:
        H.setUpClass()
        H.sql(f"insert into auth.users values({lit(owner)});insert into monitor_v2.devices values({lit(device)},{lit(owner)},'mixed benchmark');"
              f"insert into monitor_v2.credentials(device_id,token_hash) values({lit(device)},{lit(token)})",role=False)
        H.sql('checkpoint',role=False)
        initial=allocation()['total']
        all_start=lsn()
        for index,(info,batches) in enumerate(cohorts):
            age=(4,2,0)[index]
            boot,producer=info['boot'],info['producer']
            uptime=round(time.time()*1000)-info['epoch']
            reset=f'update monitor_v2.credentials set window_count=0 where device_id={lit(device)}'
            H.sql(reset)
            assert json.loads(H.sql(rpc('register_producer',token,device,boot,producer,uptime)))['active']
            before=lsn()
            lines=[]
            wire=0
            n=0
            for batch in batches:
                batch['device_id']=device
                n+=len(batch['items'])
                wire+=len(json.dumps(batch,separators=(',',':')).encode())
                lines += [reset+';',r'\timing on',ingest(batch,token)+';',r'\timing off']
                for item in batch['items']:
                    if item['stream']!='traffic' or item['values']['rx_bytes_delta'] is None:
                        continue
                    for scope,values in [('combined',item['values']),*item['detail']['uplinks'].items()]:
                        for i,direction in enumerate(('rx','tx')):
                            expected[scope][i]+=int(values[direction+'_bytes_delta'])
            started=time.monotonic()
            replies,timings=measured(lines)
            elapsed=time.monotonic()-started
            ingest_wal=wal(before)
            assert len(replies)==len(batches)
            assert sum(len(r['items']) for r in replies)==n
            assert all(i['status']=='stored' for r in replies for i in r['items']),Counter(i.get('reason',i['status']) for r in replies for i in r['items'])
            assert json.loads(H.sql(ingest(batches[0],token)))==replies[0]
            if age:
                H.sql(f"update monitor_v2.receipts set received_at=now()-interval '{age} days' where producer_key in (select id from monitor_v2.producers where device_id={lit(device)} and boot_id={lit(boot)})",role=False)
            pre=allocation()
            before_counts=counts()
            reclaim_start=lsn()
            removed,reclaim_ms=reclaim(device)
            reclaim_wal=wal(reclaim_start)
            after_counts=counts()
            if index==0:
                assert removed['observations']>0 and after_counts['observations']<before_counts['observations']
                assert after_counts['receipts']==len(batches)
                assert json.loads(H.sql(ingest(batches[0],token)))==replies[0]
                replay={**batches[0],'batch_id':str(uuid.uuid4()),'items':[x for x in batches[0]['items'] if x['stream']=='cpu']}
                assert replay['items']
                assert all(x['reason']=='pruned_identity' for x in json.loads(H.sql(ingest(replay,token)))['items'])
                first_boot,first_batch=boot,batches[0]
            if index==2:
                H.sql(f"update monitor_v2.receipts set received_at=now()-interval '9 days' where producer_key in (select id from monitor_v2.producers where device_id={lit(device)} and boot_id={lit(first_boot)})",role=False)
                expiry_removed,_=reclaim(device)
                assert expiry_removed['receipts']>0 and expiry_removed['observations']>0
                H.sql(reset)
                pruned=json.loads(H.sql(ingest(first_batch,token)))
                assert all(x['status']=='rejected' and x['reason']=='pruned_identity' for x in pruned['items'])
            vac_start=lsn()
            started=time.monotonic()
            run_sql(['vacuum (analyze);'],role=False)
            vacuum_ms=(time.monotonic()-started)*1000
            vacuum_wal=wal(vac_start)
            post=allocation()
            detail=retained_detail()
            if label=='candidate':assert detail['unreferenced_nonnull_slots']==0,detail
            billing={}
            for scope,totals in expected.items():
                query=f"select monitor_v2.traffic_summary({lit(device)},date_trunc('day',now(),'UTC')-interval '6 days',date_trunc('day',now(),'UTC')+interval '1 day',{lit(scope)})"
                data,stats=owner_query(owner,query)
                assert [int(data['rx_bytes_exact']),int(data['tx_bytes_exact'])]==totals,(scope,data,totals)
                assert data['unallocated_all_retained']['rx_bytes'] is None
                assert data['unallocated_all_retained']['tx_bytes'] is None
                billing[scope]=stats
            # Fixed, aligned range keeps repeated read inputs identical.
            raw,raw_stats=owner_query(owner,f"select monitor_v2.raw_history({lit(device)},'cpu',date_trunc('hour',now(),'UTC')-interval '1 day',date_trunc('hour',now(),'UTC')+interval '1 hour',2160)")
            rollup,rollup_stats=owner_query(owner,f"select monitor_v2.rollup_history({lit(device)},'traffic','day',date_trunc('day',now(),'UTC')-interval '6 days',date_trunc('day',now(),'UTC')+interval '1 day')")
            assert sum(int(r['rx_bytes'] or 0) for r in rollup['rows'])==expected['combined'][0]
            print(json.dumps({'variant':label,'cohort':index+1,'age_days':age,'minutes':args.minutes,
                'observations':n,'requests':len(batches),'wire_bytes':wire,'elapsed_s':round(elapsed,3),
                'ingest_timing':timings,'ingest_wal_with_window_resets':ingest_wal,'counts_before_reclaim':before_counts,
                'allocation_before_reclaim':pre,'reclaim':removed,'reclaim_ms_including_psql':reclaim_ms,
                'reclaim_wal':reclaim_wal,'counts_after_reclaim':after_counts,'vacuum_ms':round(vacuum_ms,3),
                'vacuum_wal':vacuum_wal,'allocation_after_vacuum':post,'retained_detail':detail,'billing_query':billing,
                'raw_query':raw_stats,'raw_rows':len(raw['rows']),'rollup_query':rollup_stats,'exact_bytes':expected,
                **({'expiry_reclaim':expiry_removed} if index==2 else {})}),flush=True)
        print(json.dumps({'variant':label,'initial_allocation':initial,'final_allocation':allocation()['total'],
                          'total_wal_including_fixture_aging':wal(all_start),'final_counts':counts(),
                          'scope':'accelerated three-cohort native mixed fixture, not steady state or hosted'}),flush=True)
    finally:
        H.doClassCleanups()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixture',type=Path)
    parser.add_argument('--minutes',type=int,default=120,help='minutes per cohort (10–720)')
    parser.add_argument('--uplinks',type=int,choices=[1,2],default=2)
    parser.add_argument('--baseline',help='trusted local commit with comparison compact SQL schema')
    args=parser.parse_args()
    if not 10<=args.minutes<=720 or not args.fixture.is_file():
        parser.error('fixture required; minutes must be 10–720')
    cohorts=[workload(args.minutes,args.fixture,age,args.uplinks) for age in (4,2,0)]
    if args.baseline:
        rev=subprocess.check_output(['git','rev-parse','--verify','--end-of-options',args.baseline+'^{commit}'],cwd=ROOT,text=True).strip()
        with tempfile.TemporaryDirectory(prefix='nicx-benchmark-schema-') as temp:
            for name in fixture.SCHEMA:
                file=f'compact-{name}.sql'
                (Path(temp)/file).write_bytes(subprocess.check_output(['git','show',rev+':v2/schema/'+file],cwd=ROOT))
            H.schema_dir=Path(temp)
            run(args,cohorts,'baseline')
        H.schema_dir=ROOT/'v2/schema'
    run(args,cohorts,'candidate')


if __name__=='__main__':
    main()
