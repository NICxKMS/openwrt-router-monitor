#!/usr/bin/env python3
"""Accelerated mixed native PostgreSQL workload with real committed batches.

Uses the existing disposable socket-only cluster. No DB URL, live credentials
or hosted service. Receipt aging and rate-window resets are fixture mutations;
WAL includes them, and this is not a wall-clock soak or provider quota test.
"""
import argparse
import gzip
from collections import Counter
import importlib.util
import json
import math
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
                    'p95_ms':round(sorted(durations)[min(len(durations)-1,math.ceil(len(durations)*.95)-1)],3)}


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
            'database_bytes':int(H.sql('select pg_database_size(current_database())',role=False)),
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


def owner_query(owner, query, repeats=21):
    replies,stats=measured(['set role authenticated;',f'set request.jwt.claim.sub={lit(owner)};',
                             r'\timing on']+[query+';']*repeats,role=False)
    assert len(replies)==repeats
    stats['json_response_bytes']=len(json.dumps(replies[0],separators=(',',':')).encode())
    return replies[0],stats


def retained_detail():
    return json.loads(H.sql("""select jsonb_build_object(
      'nonnull_slots',count(*) filter(where e.item<>'null'::jsonb),
      'unreferenced_nonnull_slots',count(*) filter(where e.item<>'null'::jsonb and o.receipt_key is null),
      'unreferenced_json_bytes',coalesce(sum(octet_length(e.item::text)) filter(where e.item<>'null'::jsonb and o.receipt_key is null),0))
      from monitor_v2.observation_blocks b cross join lateral jsonb_array_elements(b.items) with ordinality e(item,ordinal)
      left join monitor_v2.observations o on o.receipt_key=b.id and o.detail_offset=e.ordinal-1"""))


def raw_row_reference():
    """Equal-information, per-observation JSONB control in a disposable DB.

    The reference has the same typed columns, exact fingerprints, identities,
    receipt and structural references. Only physical block/offset addressing
    is replaced by inline readable detail. It is a native layout comparison,
    not the deployed V1 layout or a second production storage path.
    """
    legacy=H.sql("select count(*) from information_schema.columns where table_schema='monitor_v2' and table_name='observations' and column_name='block_key'",role=False)=='1'
    detail="b.items->o.detail_offset"+("->'detail'" if legacy else "")
    H.sql(f"""create table public.raw_row_reference as
      select o.producer_key,o.stream_id,o.seq,o.source_ms,o.interval_start_ms,
       o.policy_revision,o.interval_start_at,o.observed_at,o.effective_at,
       o.clock_quality,o.status,o.receipt_key,o.structural_id,o.fingerprint,
       o.cpu_pct,o.load1,o.mem_total_kb,o.mem_available_kb,o.temp_c,
       o.rx_bytes_delta,o.tx_bytes_delta,{detail} as detail
      from monitor_v2.observations o left join monitor_v2.observation_blocks b on b.id=o.receipt_key and o.detail_offset is not null;
      alter table public.raw_row_reference add primary key(producer_key,stream_id,seq);
      create index on public.raw_row_reference(producer_key,stream_id,effective_at,seq);
      create index on public.raw_row_reference(receipt_key);
      create index on public.raw_row_reference(structural_id) where structural_id is not null;
    """,role=False)
    try:
        run_sql(['vacuum (analyze) public.raw_row_reference;'],role=False)
        mismatch=int(H.sql(f"""select count(*) from monitor_v2.observations o
          full join public.raw_row_reference r using(producer_key,stream_id,seq)
          left join monitor_v2.observation_blocks b on b.id=o.receipt_key and o.detail_offset is not null
          where o.producer_key is null or r.producer_key is null
          or (to_jsonb(o)-'block_key'-'detail_offset') is distinct from (to_jsonb(r)-'detail')
          or ({detail}) is distinct from r.detail""",role=False))
        assert mismatch==0,mismatch
        reference=int(H.sql("select pg_total_relation_size('public.raw_row_reference')",role=False))
        packed=int(H.sql("select pg_total_relation_size('monitor_v2.observations')+pg_total_relation_size('monitor_v2.observation_blocks')",role=False))
        return {'rows':int(H.sql('select count(*) from public.raw_row_reference',role=False)),
                'equal_information_mismatches':mismatch,'inline_reference_bytes':reference,
                'packed_allocated_bytes':packed,'raw_reduction_percent':round(100*(reference-packed)/reference,3)}
    finally:
        H.sql('drop table public.raw_row_reference',role=False)


def vacuum_stats():
    return json.loads(H.sql("""select coalesce(jsonb_object_agg(relname,jsonb_build_object(
      'live_rows',n_live_tup,'dead_rows',n_dead_tup,'autovacuum_count',autovacuum_count,
      'vacuum_count',vacuum_count,'autoanalyze_count',autoanalyze_count)), '{}')
      from pg_stat_user_tables where schemaname='monitor_v2'""",role=False))


def populate_horizons(device, owner, scopes, expected):
    """Size-only historical fixture on the *same* database as the ingest run.

    Older missing quarter-hours and rollups are populated directly. This
    measures actual allocated relations, indexes, TOAST and query costs;
    it is not historical ingestion, not actual router traffic, and not a
    claim that synthesized rollups reconcile with the separate byte ledger.
    Existing ingested rows are never replaced.
    """
    d=lit(device)
    scopes_sql=','.join(lit(s) for s in scopes)
    # Leave a seven-day gap boundary between this population and the
    # six-day accelerated cohorts; no double counting with ingested data.
    bounds="date_trunc('day',now(),'UTC')-interval '399 days',date_trunc('day',now(),'UTC')-interval '7 days 15 minutes',interval '15 minutes'"
    scope_rows="unnest(array["+scopes_sql+"])"
    before=allocation()
    start_wal=lsn()
    start=time.monotonic()
    # Values are decimal byte counts, with combined equal to the sum of
    # present roles; interval lengths partition a quarter-hour.
    weight="case scope when 'combined' then "+str(len(scopes)-1)+" else 1 end"
    packed_buckets=H.sql("select to_regclass('monitor_v2.traffic_bucket_sets') is not null",role=False)=='t'
    if packed_buckets:
        def slot(scope):
            if scope not in scopes:return 'null'
            factor=len(scopes)-1 if scope=='combined' else 1
            return f"row({1234567*factor},{765432*factor},89,89,890000,890000,int4multirange(int4range(5000,895000)),int4multirange(int4range(5000,895000)),false,false)::monitor_v2.bucket_value"
        n=int(H.sql(f"""with inserted as (
          insert into monitor_v2.traffic_bucket_sets(device_id,bucket,combined,wan,usbwan)
          select {d},at,{slot('combined')},{slot('wan')},{slot('usbwan')}
          from generate_series({bounds}) at on conflict do nothing returning 1
        ) select count(*) from inserted""",role=False))
        bucket_totals={scope:[n*1234567*(len(scopes)-1 if scope=='combined' else 1),n*765432*(len(scopes)-1 if scope=='combined' else 1),n] for scope in scopes}
    else:
        added=H.sql(f"""with inserted as (
          insert into monitor_v2.traffic_buckets(device_id,bucket,rx_bytes,tx_bytes,rx_count,tx_count,rx_covered_ms,tx_covered_ms,scope,rx_wall,tx_wall)
          select {d},at,1234567*({weight}),765432*({weight}),89,89,890000,890000,scope,
           int4multirange(int4range(5000,895000)),int4multirange(int4range(5000,895000))
          from generate_series({bounds}) at cross join {scope_rows} scope
          on conflict do nothing returning scope,rx_bytes,tx_bytes
        ) select coalesce(jsonb_object_agg(scope,jsonb_build_array(rx,tx,n)),'{{}}') from
          (select scope,sum(rx_bytes) rx,sum(tx_bytes) tx,count(*) n from inserted group by scope) s""",role=False)
        bucket_totals=json.loads(added)
    fixture_boot=lit(str(uuid.uuid4()))
    packed=H.sql("select count(*) from information_schema.columns where table_schema='monitor_v2' and table_name='traffic_boundary' and column_name='wan_rx_bytes'",role=False)=='1'
    if packed:
        # Same logical rows, packed only because endpoints are identical.
        combined=len(scopes)-1
        role=lambda name,value:str(value) if name in scopes else 'null'
        n=int(H.sql(f"""with inserted as (
          insert into monitor_v2.traffic_boundary(device_id,boot_id,start_ms,start_at,end_at,duration_ms,
           rx_bytes,tx_bytes,wan_rx_bytes,wan_tx_bytes,usbwan_rx_bytes,usbwan_tx_bytes)
          select {d},{fixture_boot},i*900000,at+interval '14 minutes 55 seconds',at+interval '15 minutes 5 seconds',
           10000,{1234*combined},{765*combined},{role('wan',1234)},{role('wan',765)},{role('usbwan',1234)},{role('usbwan',765)}
          from (select at,row_number() over(order by at) i from generate_series({bounds}) at) t returning 1
        ) select count(*) from inserted""",role=False))
        boundary_totals={scope:[n*1234*(combined if scope=='combined' else 1),n*765*(combined if scope=='combined' else 1),n] for scope in scopes}
    else:
        added=H.sql(f"""with inserted as (
          insert into monitor_v2.traffic_boundary(device_id,boot_id,start_ms,start_at,end_at,duration_ms,rx_bytes,tx_bytes,scope)
          select {d},{fixture_boot},i*900000,at+interval '14 minutes 55 seconds',at+interval '15 minutes 5 seconds',
           10000,1234*({weight}),765*({weight}),scope
          from (select at,row_number() over(order by at) i from generate_series({bounds}) at) t
          cross join {scope_rows} scope returning scope,rx_bytes,tx_bytes
        ) select jsonb_object_agg(scope,jsonb_build_array(rx,tx,n)) from
          (select scope,sum(rx_bytes) rx,sum(tx_bytes) tx,count(*) n from inserted group by scope) s""",role=False)
        boundary_totals=json.loads(added)
    for scope in scopes:
        expected[scope]=[expected[scope][i]+int(bucket_totals[scope][i])+int(boundary_totals[scope][i]) for i in range(2)]
    # All retention tiers, populated only where genuine ingest has not
    # already produced a bucket. These independent gauge/count values
    # deliberately do not pretend to be reconciled historical telemetry.
    H.sql(f"""insert into monitor_v2.metric_rollups(
        device_id,stream_id,resolution,bucket,commit_revision,sample_count,valid_status_count,
        gauge_min,gauge_max,gauge_sum,gauge_count,secondary_min,secondary_max,secondary_sum,secondary_count,
        cpu_duration_ms,cpu_weighted_sum,rx_sum,tx_sum,rx_count,tx_count,rx_interval_ms,tx_interval_ms)
      select {d},sid,res,at,(select coalesce(max(id),0) from monitor_v2.receipts),60,60,
        case when sid<>3 then 20.0 end,case when sid<>3 then 40.0 end,case when sid<>3 then 1800.0 else 0 end,
        case when sid<>3 then 60 else 0 end,
        case when sid in (1,2) then 10.0 end,case when sid in (1,2) then 50.0 end,
        case when sid in (1,2) then 1800.0 else 0 end,case when sid in (1,2) then 60 else 0 end,
        case when sid=1 then 600000 else 0 end,case when sid=1 then 18000000 else 0 end,
        case when sid=3 then 1234567 else 0 end,case when sid=3 then 765432 else 0 end,
        case when sid=3 then 60 else 0 end,case when sid=3 then 60 else 0 end,
        case when sid=3 then 600000 else 0 end,case when sid=3 then 600000 else 0 end
      from (values ('hour','30 days','1 hour'),('day','180 days','1 day'),
        ('week','2 years','1 week'),('month','5 years','1 month'),('year','10 years','1 year')) t(res,age,step)
      cross join lateral generate_series(date_trunc(res,now(),'UTC')-age::interval,date_trunc(res,now(),'UTC'),step::interval) at
      cross join unnest(array[1,2,3,5]) sid
      on conflict do nothing""",role=False)
    run_sql(['vacuum (analyze);'],role=False)
    after=allocation()
    queries={}
    for scope,totals in expected.items():
        data,stats=owner_query(owner,f"select monitor_v2.traffic_summary({d},date_trunc('day',now(),'UTC')-interval '399 days',date_trunc('day',now(),'UTC')+interval '1 day',{lit(scope)})")
        assert [int(data['rx_bytes_exact']),int(data['tx_bytes_exact'])]==totals,(scope,totals,data)
        queries[scope]=stats
    tier_counts=json.loads(H.sql("select jsonb_object_agg(resolution,n) from (select resolution,count(*) n from monitor_v2.metric_rollups group by resolution)t"))
    print(json.dumps({'type':'full-horizon-population','historical_fixture_only':True,
        'billing_inserted_buckets':bucket_totals,'billing_inserted_boundary':boundary_totals,
        'rollup_counts':tier_counts,'before':before,'after':after,'allocation_added':after['total']-before['total'],
        'elapsed_s':round(time.monotonic()-start,3),'wal_bytes':wal(start_wal),'billing_queries':queries,
        'target_150mb_met':after['total']<=150000000,'target_150mib_met':after['total']<=150*1024*1024}),flush=True)


def run(args,cohorts,label):
    device,owner,token=(cohorts[0][0][x] for x in ('device','owner','token'))
    expected={s:[0,0] for s in ('combined','wan','usbwan')[:args.uplinks+1]}
    H.setUpClass()
    try:
        H.sql(f"insert into auth.users values({lit(owner)});insert into monitor_v2.devices values({lit(device)},{lit(owner)},'mixed benchmark');"
              f"insert into monitor_v2.credentials(device_id,token_hash) values({lit(device)},{lit(token)})",role=False)
        H.sql('checkpoint',role=False)
        initial=allocation()['total']
        all_start=lsn()
        for index,(info,batches) in enumerate(cohorts):
            age=args.ages[index]
            boot,producer=info['boot'],info['producer']
            uptime=round(time.time()*1000)-info['epoch']
            reset=f'update monitor_v2.credentials set window_count=0 where device_id={lit(device)}'
            H.sql(reset)
            if index:
                # Distinct simulated day cohorts share the real wall clock.
                # Reset byte-day only at the declared day boundary, not each
                # upload. Keep actual per-day pool admission within a cohort.
                H.sql(f"update monitor_v2.credentials set byte_day=(now() at time zone 'UTC')::date-1 where device_id={lit(device)}")
            assert json.loads(H.sql(rpc('register_producer',token,device,boot,producer,uptime)))['active']
            before=lsn()
            lines=[]
            wire=0;compressed_wire=0;chosen_wire=0
            n=0
            for batch in batches:
                batch['device_id']=device
                n+=len(batch['items'])
                encoded=json.dumps(batch,separators=(',',':')).encode()
                wire+=len(encoded)
                compressed=len(gzip.compress(encoded,compresslevel=6,mtime=0))
                compressed_wire+=compressed;chosen_wire+=min(len(encoded),compressed) if len(encoded)>=1024 else len(encoded)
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
            if index==0 and age>=3:
                assert removed['observations']>0 and after_counts['observations']<before_counts['observations']
                assert after_counts['receipts']==len(batches)
                assert json.loads(H.sql(ingest(batches[0],token)))==replies[0]
                replay={**batches[0],'batch_id':str(uuid.uuid4()),'items':[x for x in batches[0]['items'] if x['stream']=='cpu']}
                assert replay['items']
                assert all(x['reason']=='pruned_identity' for x in json.loads(H.sql(ingest(replay,token)))['items'])
                first_boot,first_batch=boot,batches[0]
            if index==len(cohorts)-1 and args.ages[0]>=3:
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
            auto_stats=vacuum_stats()
            detail=retained_detail()
            if label=='candidate':assert detail['unreferenced_nonnull_slots']==0,detail
            billing={}
            for scope,totals in expected.items():
                query=f"select monitor_v2.traffic_summary({lit(device)},date_trunc('day',now(),'UTC')-interval '7 days',date_trunc('day',now(),'UTC')+interval '1 day',{lit(scope)})"
                data,stats=owner_query(owner,query)
                assert [int(data['rx_bytes_exact']),int(data['tx_bytes_exact'])]==totals,(scope,data,totals)
                assert data['unallocated_all_retained']['rx_bytes'] is None
                assert data['unallocated_all_retained']['tx_bytes'] is None
                billing[scope]=stats
            # Fixed, aligned range keeps repeated read inputs identical.
            raw,raw_stats=owner_query(owner,f"select monitor_v2.raw_history({lit(device)},'cpu',date_trunc('hour',now(),'UTC')-interval '1 day',date_trunc('hour',now(),'UTC')+interval '1 hour',2160)")
            rollup,rollup_stats=owner_query(owner,f"select monitor_v2.rollup_history({lit(device)},'traffic','day',date_trunc('day',now(),'UTC')-interval '7 days',date_trunc('day',now(),'UTC')+interval '1 day')")
            assert sum(int(r['rx_bytes'] or 0) for r in rollup['rows'])==expected['combined'][0]
            print(json.dumps({'variant':label,'cohort':index+1,'age_days':age,'minutes':args.minutes,
                'observations':n,'requests':len(batches),'wire_bytes':wire,'gzip_fixture_bytes':compressed_wire,'agent_codec_selected_bytes':chosen_wire,'elapsed_s':round(elapsed,3),
                'ingest_timing':timings,'ingest_wal_with_window_resets':ingest_wal,'counts_before_reclaim':before_counts,
                'allocation_before_reclaim':pre,'reclaim':removed,'reclaim_ms_including_psql':reclaim_ms,
                'reclaim_wal':reclaim_wal,'counts_after_reclaim':after_counts,'vacuum_ms':round(vacuum_ms,3),
                'vacuum_wal':vacuum_wal,'allocation_after_vacuum':post,'vacuum_stats':auto_stats,'retained_detail':detail,'billing_query':billing,
                'raw_query':raw_stats,'raw_rows':len(raw['rows']),'rollup_query':rollup_stats,'exact_bytes':expected,
                **({'expiry_reclaim':expiry_removed} if index==len(cohorts)-1 and args.ages[0]>=3 else {})}),flush=True)
        if args.full_horizons:populate_horizons(device,owner,list(expected),expected)
        final=allocation()
        if args.raw_reference:
            print(json.dumps({'type':'raw-row-reference','variant':label,**raw_row_reference()}),flush=True)
        print(json.dumps({'variant':label,'initial_allocation':initial,'final_allocation':final['total'],'final_database_bytes':final['database_bytes'],
                          'total_wal_including_fixture_aging':wal(all_start),'final_counts':counts(),
                          'scope':'accelerated native mixed fixture, not wall-clock steady state or hosted','ages_days':args.ages}),flush=True)
    finally:
        H.doClassCleanups()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixture',type=Path)
    parser.add_argument('--minutes',type=int,default=120,help='minutes per cohort (10–1440)')
    parser.add_argument('--ages',default='4,2,0',help='descending distinct cohort ages in days, 0–5')
    parser.add_argument('--uplinks',type=int,choices=[1,2],default=2)
    parser.add_argument('--full-horizons',action='store_true',help='populate older synthetic billing/rollup rows in the same database after ingest')
    parser.add_argument('--raw-reference',action='store_true',help='compare retained raw allocation against a matched inline JSONB row layout')
    parser.add_argument('--baseline',help='trusted local commit with comparison compact SQL schema')
    args=parser.parse_args()
    try:args.ages=[int(x) for x in args.ages.split(',')]
    except ValueError:parser.error('ages must be comma-separated integer days')
    if not 10<=args.minutes<=1440 or not args.fixture.is_file() or not args.ages or args.ages!=sorted(set(args.ages),reverse=True) or args.ages[-1]!=0 or not all(0<=x<=5 for x in args.ages):
        parser.error('fixture required; minutes 10–1440; distinct descending ages 0–5 ending in 0')
    # First cohort must exercise expiry, not leave uninitialized replay test.
    if args.ages[0]<3:parser.error('first cohort age must be at least 3 days')
    cohorts=[workload(args.minutes,args.fixture,age,args.uplinks) for age in args.ages]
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
