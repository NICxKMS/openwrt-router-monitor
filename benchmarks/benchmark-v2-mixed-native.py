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


def workload(minutes, path, age, uplinks, epoch=None, dynamic=False):
    result = subprocess.run(['node', '--import', 'tsx', 'benchmarks/benchmark-v2-ingest.ts',
                             str(minutes), str(path), '--emit-only', f'--uplinks={uplinks}', f'--age-days={age}']+(['--dynamic-uplinks'] if dynamic else [])+([f'--epoch-ms={epoch}'] if epoch is not None else []),
                            cwd=ROOT, check=True, capture_output=True, text=True, timeout=180)
    rows = [json.loads(line) for line in result.stdout.splitlines()]
    assert rows[0]['type'] == 'workload'
    return rows[0], rows[1:]


# Test-only clock injection. The actual production SQL remains unchanged;
# both comparison schemas get exactly the same clock substitution. A
# session-local GUC avoids rewriting receipt rows just to advance time.
CLOCKED=False
CLOCK_CALL=re.compile(r'\b(?:now|clock_timestamp|statement_timestamp|transaction_timestamp)\(\)',re.I)
CLOCK_SQL="""create function public.nicx_fixture_now() returns timestamptz
language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(to_timestamp(nullif(current_setting('nicx.fixture_clock',true),'')::double precision/1000),statement_timestamp())
$$;
"""
real_sql=H.sql
def clock_sql(query):
    return CLOCK_CALL.sub('public.nicx_fixture_now()',query) if CLOCKED else query

@classmethod
def fixture_sql(cls, query, role=True, error=None):
    return real_sql(clock_sql(query),role=role,error=error)
H.sql=fixture_sql

def set_clock(epoch_ms):
    if CLOCKED:H.env['PGOPTIONS']=f'-c nicx.fixture_clock={int(epoch_ms)}'

def schema_fixture(directory, revision=None):
    for name in fixture.SCHEMA:
        file=f'compact-{name}.sql'
        source=(subprocess.check_output(['git','show',revision+':v2/schema/'+file],cwd=ROOT,text=True)
                if revision else (ROOT/'v2/schema'/file).read_text())
        (directory/file).write_text((CLOCK_SQL if CLOCKED and name=='runtime' else '')+clock_sql(source))


def run_sql(lines, role=True):
    result = subprocess.run(H.command, input=('set role service_role;\n' if role else '')+'\n'.join(clock_sql(line) for line in lines)+'\n',
                            env=H.env, text=True, capture_output=True, timeout=300)
    if result.returncode:
        raise RuntimeError(result.stderr[-2000:])
    return result.stdout.splitlines()


def measured(lines, role=True, samples=False):
    output = run_sql(lines, role)
    durations = [float(m.group(1)) for line in output if (m:=re.fullmatch(r'Time: ([0-9.]+) ms.*',line))]
    replies = [json.loads(line) for line in output if line.startswith('{')]
    assert len(replies)==len(durations),output[:3]
    assert all(line=='maintenance:false' for line in output if line.startswith('maintenance:')),output[:3]
    return replies,{'count':len(durations),'median_ms':round(statistics.median(durations),3),
                    'p95_ms':round(sorted(durations)[min(len(durations)-1,math.ceil(len(durations)*.95)-1)],3),
                    **({'sample_ms':durations} if samples else {})}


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
    index_bytes=json.loads(H.sql("""select coalesce(jsonb_object_agg(c.relname,pg_total_relation_size(c.oid)),'{}')
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='monitor_v2' and c.relkind='i'""",role=False))
    return {'total':sum(x['total'] for x in rows),'relations':rows,'index_bytes':index_bytes,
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


def owner_query(owner, query, repeats=21, samples=False):
    replies,stats=measured(['set role authenticated;',f'set request.jwt.claim.sub={lit(owner)};',
                             r'\timing on']+[query+';']*repeats,role=False,samples=samples)
    assert len(replies)==repeats
    if samples:assert all(r==replies[0] for r in replies), 'chart snapshot changed during repeated reads'
    encoded=json.dumps(replies[0],separators=(',',':')).encode()
    stats['json_response_bytes']=len(encoded)
    stats['gzip_response_bytes']=len(gzip.compress(encoded,compresslevel=6,mtime=0))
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


def populate_horizons(device, owner, scopes, expected, rolling=False, rich=False):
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
    if rolling:
        # Fill the entire retained 400-day horizon up to the first real bucket.
        # Keep the generated historical boundaries disjoint from actual ingest.
        oldest=H.sql(f"select (min(bucket)-interval '15 minutes')::text from monitor_v2.traffic_buckets where device_id={d}")
        assert oldest
        bounds=f"date_bin(interval '15 minutes',now()-interval '400 days','2000-01-01 UTC'::timestamptz),{lit(oldest)}::timestamptz,interval '15 minutes'"
    scope_rows="unnest(array["+scopes_sql+"])"
    before=allocation()
    start_wal=lsn()
    start=time.monotonic()
    # Values are decimal byte counts, with combined equal to the sum of
    # present roles; interval lengths partition a quarter-hour.
    weight="case scope when 'combined' then "+str(len(scopes)-1)+" else 1 end"
    packed_buckets=H.sql("select to_regclass('monitor_v2.traffic_bucket_sets') is not null",role=False)=='t'
    dynamic=[scope for scope in scopes if scope.startswith('uplink:')]
    keys={}
    if dynamic:
        assert packed_buckets,'dynamic workload needs a compatible packed schema'
        keys=json.loads(H.sql(f"select jsonb_object_agg(scope,scope_key) from monitor_v2.traffic_scope_catalog where device_id={d}",role=False))
        assert set(dynamic)==set(keys),(dynamic,keys)
    if packed_buckets:
        def slot(scope):
            if scope not in scopes:return 'null'
            factor=len(scopes)-1 if scope=='combined' else 1
            return f"row({1234567*factor},{765432*factor},89,89,890000,890000,int4multirange(int4range(5000,895000)),int4multirange(int4range(5000,895000)),false,false)::monitor_v2.bucket_value"
        extra_col=extra_value=''
        if dynamic:
            extra_col=',dynamic_scopes'
            flat=H.sql("select to_regprocedure('monitor_v2.pack_scoped_bucket(bigint,monitor_v2.bucket_value)') is not null",role=False)=='t'
            def encoded(scope):
                return (f"monitor_v2.pack_scoped_bucket({keys[scope]},{slot(scope)})" if flat else
                        f"row({keys[scope]},{slot(scope)})::monitor_v2.scoped_bucket_value")
            extra_value=',array['+','.join(encoded(scope) for scope in dynamic)+']'
        n=int(H.sql(f"""with inserted as (
          insert into monitor_v2.traffic_bucket_sets(device_id,bucket,combined,wan,usbwan{extra_col})
          select {d},at,{slot('combined')},{slot('wan')},{slot('usbwan')}{extra_value}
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
    fixture_boot=lit(str(uuid.uuid5(uuid.UUID(device),'capacity-historical-boundaries')))
    packed=H.sql("select count(*) from information_schema.columns where table_schema='monitor_v2' and table_name='traffic_boundary' and column_name='wan_rx_bytes'",role=False)=='1'
    if packed:
        # Same logical rows, packed only because endpoints are identical.
        narrow=H.sql("select count(*) from information_schema.columns where table_schema='monitor_v2' and table_name='traffic_boundary' and column_name='boot_key'",role=False)=='1'
        boot_col=boot_val=''
        if narrow:
            H.sql(f"insert into monitor_v2.boot_anchors(device_id,boot_id,estimated_boot_at) values({d},{fixture_boot},now()-interval '400 days')",role=False)
            key=H.sql(f"select boot_key from monitor_v2.boot_anchors where device_id={d} and boot_id={fixture_boot}",role=False)
            boot_col=',boot_key';boot_val=','+key
        combined=len(scopes)-1
        role=lambda name,value:str(value) if name in scopes else 'null'
        extra_col=extra_value=''
        if dynamic:
            extra_col=',dynamic_scopes'
            extra_value=',array['+','.join(f"row({keys[scope]},1234,765)::monitor_v2.scoped_boundary_value" for scope in dynamic)+']'
        n=int(H.sql(f"""with inserted as (
          insert into monitor_v2.traffic_boundary(device_id,boot_id{boot_col},start_ms,start_at,end_at,duration_ms,
           rx_bytes,tx_bytes,wan_rx_bytes,wan_tx_bytes,usbwan_rx_bytes,usbwan_tx_bytes{extra_col})
          select {d},{fixture_boot}{boot_val},i*900000,at+interval '14 minutes 55 seconds',at+interval '15 minutes 5 seconds',
           10000,{1234*combined},{765*combined},{role('wan',1234)},{role('wan',765)},{role('usbwan',1234)},{role('usbwan',765)}{extra_value}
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
    if rolling:assert all(v[2]>37000 for v in boundary_totals.values()),boundary_totals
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
    core_allocation=allocation()
    if rich:
        H.sql(f"""insert into monitor_v2.metric_rollups(
            device_id,stream_id,resolution,bucket,commit_revision,sample_count,valid_status_count,
            gauge_min,gauge_max,gauge_sum,gauge_count,secondary_min,secondary_max,secondary_sum,secondary_count,
            cpu_duration_ms,cpu_weighted_sum,rx_sum,tx_sum,rx_count,tx_count,rx_interval_ms,tx_interval_ms)
          select {d},sid,res,at,(select coalesce(max(id),0) from monitor_v2.receipts),60,40,
            g,g,g*45,45,h,h,h*30,30,0,0,0,0,0,0,0,0
          from (values ('hour','30 days','1 hour'),('day','180 days','1 day'),
             ('week','2 years','1 week'),('month','5 years','1 month'),('year','10 years','1 year')) t(res,age,step)
          cross join lateral generate_series(date_trunc(res,now(),'UTC')-age::interval,date_trunc(res,now(),'UTC'),step::interval) at
          cross join (values (4,0.5,0.1),(6,12,100),(7,-70,20),(8,3,1),(12,45,0.25)) g(sid,g,h)
          on conflict do nothing""",role=False)
    run_sql(['vacuum (analyze);'],role=False)
    after=allocation()
    if rich:
        print(json.dumps({'type':'rich-horizon-allocation','before':core_allocation,'after':after,
          'rich_rows':json.loads(H.sql("select jsonb_object_agg(stream_id,n) from (select stream_id,count(*) n from monitor_v2.metric_rollups where stream_id in (4,6,7,8,12) group by stream_id)t")),
          'note':'synthetic missing older buckets; whole database allocation includes vacuum effects'}),flush=True)
    queries={}
    horizon_from="date_bin(interval '15 minutes',now()-interval '400 days','2000-01-01 UTC'::timestamptz)" if rolling else "date_trunc('day',now(),'UTC')-interval '399 days'"
    for scope,totals in expected.items():
        data,stats=owner_query(owner,f"select monitor_v2.traffic_summary({d},{horizon_from},date_trunc('day',now(),'UTC')+interval '1 day',{lit(scope)})")
        assert [int(data['rx_bytes_exact']),int(data['tx_bytes_exact'])]==totals,(scope,totals,data)
        queries[scope]=stats
    tier_counts=json.loads(H.sql("select jsonb_object_agg(resolution,n) from (select resolution,count(*) n from monitor_v2.metric_rollups group by resolution)t"))
    print(json.dumps({'type':'full-horizon-population','historical_fixture_only':True,
        'billing_inserted_buckets':bucket_totals,'billing_inserted_boundary':boundary_totals,
        'rollup_counts':tier_counts,'before':before,'after':after,'allocation_added':after['total']-before['total'],
        'elapsed_s':round(time.monotonic()-start,3),'wal_bytes':wal(start_wal),'billing_queries':queries,
        'target_150mb_met':after['database_bytes']<=150000000,'target_150mib_met':after['database_bytes']<=150*1024*1024,
        'v2_relation_target_150mb_met':after['total']<=150000000}),flush=True)


def bounded_event_stress(device,owner,token,info,batches):
    """Exercise real job/claim/ingest and event caps; no physical capture."""
    d=lit(device)
    base=batches[-1]
    sent=base['sent_uptime_ms']
    snapshot=next(i['detail'] for b in reversed(batches) for i in b['items'] if i['stream']=='hardware')
    def send(items):
        packet={**base,'batch_id':str(uuid.uuid4()),'items':items}
        H.sql(f'update monitor_v2.credentials set window_count=0 where device_id={d}')
        result=json.loads(H.sql(ingest(packet,token)))
        assert all(i['status']=='stored' for i in result['items']),result
        assert json.loads(H.sql(ingest(packet,token)))==result
    def event(stream,seq,detail):
        return dict(stream=stream,seq=seq,source_ms=sent,policy_revision=1,
                    interval_start_ms=None,observed_at=None,status='valid',detail=detail)
    # Critical burst exceeds the 2,000 event cap; regular logs in the full
    # rolling workload exceed 8,000. Receipt replay remains independent.
    for start in range(0,2112,64):
        send([event('critical',100000+start+i,dict(severity=3,service='fixture',message=f'Critical burst {start+i}',count=1)) for i in range(64)])
    for i in range(60):
        if i and i%20==0:
            H.sql(f"update monitor_v2.diagnostic_requests set created_at=created_at-interval '2 days',expires_at=expires_at-interval '2 days',completed_at=completed_at-interval '2 days' where device_id={d}",role=False)
        job=str(uuid.uuid4())
        H.sql(rpc('request_diagnostic',owner,device,job,'system'))
        H.sql(f'update monitor_v2.credentials set diagnostic_window_count=0 where device_id={d}')
        claim=json.loads(H.sql(rpc('poll_diagnostic',token,device,info['boot'],info['producer'],sent)))
        assert claim['request']['id']==job
        send([event('diagnostics',i+1,dict(kind='system',request_id=job,snapshot=snapshot))])
    before=allocation()
    removed,_=reclaim(device)
    after_counts=json.loads(H.sql(f"""select jsonb_object_agg(stream_id,n) from (
      select o.stream_id,count(*) n from monitor_v2.observations o join monitor_v2.producers p on p.id=o.producer_key
      where p.device_id={d} and o.stream_id in (19,20,21) group by o.stream_id) t"""))
    assert after_counts['20']==2000 and after_counts['21']==50 and after_counts['19']<=8000,after_counts
    assert retained_detail()['unreferenced_nonnull_slots']==0
    run_sql(['vacuum (analyze);'],role=False)
    after=allocation()
    print(json.dumps({'type':'bounded-event-stress','critical_added':2112,'diagnostic_results':60,
                      'retained':after_counts,'reclaimed':removed,'before_bytes':before['database_bytes'],
                      'after_bytes':after['database_bytes']}),flush=True)


def registration_growth(device,boots=400,producers_per_boot=2):
    """Directly populate realistic retained metadata, not admitted telemetry."""
    d=lit(device)
    before=allocation()
    run_sql([f"""create temporary table fixture_new_producers(id bigint primary key);
      with anchors as (
        insert into monitor_v2.boot_anchors(device_id,boot_id,estimated_boot_at)
        select {d},gen_random_uuid(),now()-interval '10 days'-i*interval '1 day' from generate_series(1,{boots}) i
        returning device_id,boot_id
      ), inserted as (
        insert into monitor_v2.producers(device_id,boot_id,producer_id)
        select device_id,boot_id,gen_random_uuid() from anchors
          cross join generate_series(1,{producers_per_boot}) i returning id
      ) insert into fixture_new_producers select id from inserted;
      insert into monitor_v2.stream_watermarks(producer_key,stream_id,pruned_seq)
      select p.id,s,500 from fixture_new_producers p cross join generate_series(1,21) s;
      do $$ begin
        if (select count(*) from fixture_new_producers) <> {boots*producers_per_boot}
          or (select count(*) from monitor_v2.stream_watermarks w join fixture_new_producers p on w.producer_key=p.id) <> {boots*producers_per_boot*21}
        then raise exception 'fixture registration cardinality mismatch'; end if;
      end $$;"""],role=False)
    run_sql(['vacuum (analyze) monitor_v2.boot_anchors;','vacuum (analyze) monitor_v2.producers;','vacuum (analyze) monitor_v2.stream_watermarks;'],role=False)
    after=allocation()
    print(json.dumps({'type':'registration-growth','synthetic_boots':boots,'producers_per_boot':producers_per_boot,
                      'additional_database_bytes':after['database_bytes']-before['database_bytes'],
                      'total_database_bytes':after['database_bytes']}),flush=True)


def viewer_egress(device,owner):
    """Measure owner projections, then apply an explicit visible-view mix."""
    d=lit(device)
    query={
      'devices':"select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name)),'[]')) from monitor_v2.devices",
      'live':f"select jsonb_build_object('structure_revision',structure_revision,'last_active_receipt_at',last_active_receipt_at,'summary',summary) from monitor_v2.device_live where device_id={d}",
      'detail':f"select jsonb_build_object('detail',detail) from monitor_v2.collector_latest where device_id={d} and stream_id=11",
      'structure':f"select monitor_v2.current_structure({d})",
      'raw':f"select monitor_v2.raw_history({d},'cpu',date_trunc('hour',now(),'UTC')-interval '1 hour',date_trunc('hour',now(),'UTC'),400)",
      'logs':f"select monitor_v2.raw_history({d},'logs',date_trunc('hour',now(),'UTC')-interval '1 hour',date_trunc('hour',now(),'UTC'),100)",
      'hour':f"select monitor_v2.rollup_history({d},'cpu','hour',date_trunc('hour',now(),'UTC')-interval '47 hours',date_trunc('hour',now(),'UTC')+interval '1 hour')",
      'billing':f"select monitor_v2.traffic_summary({d},date_trunc('month',now(),'UTC'),date_trunc('month',now(),'UTC')+interval '1 month','combined')"}
    stats={k:owner_query(owner,v,7)[1] for k,v in query.items()}
    # Actual UI polls devices once per visible minute, overview once/minute
    # and loads details/config lazily. Conservative repeated full history
    # instead of optimistic delta compression: 8 visible hours/day,
    # 6 h overview, 1 h raw history, 1 h hourly history, plus interactions.
    per_day=dict(devices=480,live=360,detail=60,structure=4,raw=60,logs=10,hour=60,billing=10)
    totals={mode:30*sum(per_day[k]*stats[k][mode] for k in stats) for mode in ('json_response_bytes','gzip_response_bytes')}
    print(json.dumps({'type':'viewer-egress','responses':stats,'daily_requests_by_projection':per_day,
                      'monthly_response_body_bytes':totals,'visible_hours_per_day':8,
                      'scope':'measured local response bodies, projected 30 days; excludes TLS/HTTP headers, auth/static assets and provider compression'}),flush=True)


def project_stress(device,owner,token,base):
    """Post-gate isolated project saturation, not a five-router promise."""
    d=lit(device)
    # Prove exact charged-pool edge behavior using actual next writes at
    # fixture-seeded counters, rather than spending artificial wall time.
    H.sql(f"""update monitor_v2.credentials set byte_day=(now() at time zone 'UTC')::date,
      window_count=0,ordinary_bytes=67108864,accounting_bytes=0,control_bytes=0,
      admitted_bytes=67108864 where device_id={d}""")
    sent=base['sent_uptime_ms']+10000
    has_catalog=H.sql("select to_regclass('monitor_v2.traffic_scope_catalog') is not null",role=False)=='t'
    scope_ids=(json.loads(H.sql(f"select coalesce(jsonb_agg(scope order by scope),'[]'::jsonb) from monitor_v2.traffic_scope_catalog where device_id={d}",role=False))
               if has_catalog else [])
    def mixed(seq,source):
        cpu=dict(stream='cpu',seq=seq,source_ms=source,interval_start_ms=source-10000,
          observed_at=None,policy_revision=1,status='valid',values=dict(cpu_pct=10,load1=0.1))
        traffic=dict(stream='traffic',seq=seq,source_ms=source,interval_start_ms=source-10000,
          observed_at=None,policy_revision=1,status='valid',values=dict(rx_bytes_delta='123',tx_bytes_delta='0'))
        if scope_ids:
            assert len(scope_ids)<=4,'stress fixture expects one fixed reported topology'
            traffic['detail']={'uplink_scope_ids':scope_ids,'uplinks':{
                scope:dict(ifindex=i+1,rx_bytes_delta=str(123//len(scope_ids)+(i<123%len(scope_ids))),tx_bytes_delta='0')
                for i,scope in enumerate(scope_ids)}}
        return {**base,'batch_id':str(uuid.uuid4()),'sent_uptime_ms':source,'items':[cpu,traffic]}
    def individual_unallocated():
        return int(H.sql(f"select coalesce(sum(rx_bytes),0)::text from monitor_v2.traffic_unallocated where device_id={d} and scope like 'uplink:%'"))
    def unallocated():
        return int(H.sql(f"select coalesce(sum(rx_bytes),0)::text from monitor_v2.traffic_unallocated where device_id={d} and scope='combined'"))
    before=unallocated()
    individual_before=individual_unallocated()
    batch=mixed(200000,sent)
    ack=json.loads(H.sql(ingest(batch,token)))
    assert [(i['status'],i.get('reason')) for i in ack['items']]==[('rejected','capacity_priority'),('stored',None)],ack
    assert unallocated()==before+123 and json.loads(H.sql(ingest(batch,token)))==ack
    if scope_ids:assert individual_unallocated()==individual_before+123
    H.sql(f"update monitor_v2.credentials set accounting_bytes=25165824,control_bytes=8388608,admitted_bytes=100663296 where device_id={d}")
    H.sql(ingest(mixed(200001,sent+10000),token),error='daily ingress byte quota')
    assert json.loads(H.sql(ingest(batch,token)))==ack and unallocated()==before+123
    if scope_ids:assert individual_unallocated()==individual_before+123
    H.sql(f"update monitor_v2.credentials set ordinary_bytes=0,accounting_bytes=0,control_bytes=0,admitted_bytes=0,window_count=0 where device_id={d}")

    # Actual physical allocation for up to five synthetic devices. Copy only
    # retained billing/rollups, not fictitious new live telemetry or receipts.
    # This measures headroom with independent device identities; at a hard
    # budget failure, known exact replay must still be allowed.
    packed=H.sql("select to_regclass('monitor_v2.traffic_bucket_sets') is not null",role=False)=='t'
    tables=['traffic_bucket_sets' if packed else 'traffic_buckets','traffic_boundary','metric_rollups']
    devices=[];measurements=[];soft_checked=False
    def refresh():
        r=json.loads(H.sql(rpc('maintenance')))
        assert not r['busy']
        return int(r['allocated_bytes'])
    def check_soft(physical):
        nonlocal soft_checked
        if not soft_checked and 167772160<=physical<335544320:
            second=mixed(200001,sent+10000)
            previous=unallocated()
            individual_previous=individual_unallocated()
            soft_ack=json.loads(H.sql(ingest(second,token)))
            assert [(i['status'],i.get('reason')) for i in soft_ack['items']]==[('rejected','capacity_priority'),('stored',None)],soft_ack
            assert unallocated()==previous+123 and json.loads(H.sql(ingest(second,token)))==soft_ack
            if scope_ids:assert individual_unallocated()==individual_previous+123
            soft_checked=True
    for i in range(1,5):
        other=str(uuid.uuid4());devices.append(other)
        H.sql(f"insert into monitor_v2.devices values({lit(other)},{lit(owner)},'synthetic additional router'); insert into monitor_v2.credentials(device_id,token_hash) values({lit(other)},{lit(uuid.uuid4().hex+uuid.uuid4().hex)})",role=False)
        dynamic=H.sql("select to_regclass('monitor_v2.traffic_scope_catalog') is not null",role=False)=='t'
        if dynamic:
            H.sql(f"insert into monitor_v2.traffic_scope_catalog(device_id,scope,first_received_at) select {lit(other)},scope,first_received_at from monitor_v2.traffic_scope_catalog where device_id={d}",role=False)
        for table in tables:
            cols=H.sql(f"select string_agg(column_name,',' order by ordinal_position) from information_schema.columns where table_schema='monitor_v2' and table_name={lit(table)} and column_name<>'device_id'",role=False)
            # Remap packed entries to the destination's own scope keys.
            select_cols=cols
            if dynamic and 'dynamic_scopes' in cols.split(','):
                entry_type='scoped_bucket_value' if table=='traffic_bucket_sets' else 'scoped_boundary_value'
                projection=f"(select array_agg(jsonb_populate_record(null::monitor_v2.{entry_type},to_jsonb(v)||jsonb_build_object('scope_key',dst.scope_key)) order by ordinality) from unnest(b.dynamic_scopes) with ordinality v join monitor_v2.traffic_scope_catalog src on src.device_id={d} and src.scope_key=v.scope_key join monitor_v2.traffic_scope_catalog dst on dst.device_id={lit(other)} and dst.scope=src.scope)"
                select_cols=','.join(projection if c=='dynamic_scopes' else 'b.'+c for c in cols.split(','))
            if table=='traffic_boundary' and 'boot_key' in cols.split(','):
                # Independent device identity: preserve the UUIDs but assign
                # each copied boot its own genuine globally unique anchor.
                H.sql(f"insert into monitor_v2.boot_anchors(device_id,boot_id,estimated_boot_at) select {lit(other)},a.boot_id,a.estimated_boot_at from monitor_v2.boot_anchors a where a.device_id={d} and exists(select 1 from monitor_v2.traffic_boundary b where b.device_id=a.device_id and b.boot_id=a.boot_id)",role=False)
                cols=','.join(c for c in cols.split(',') if c!='boot_key')
                select_cols=select_cols.replace(',b.boot_key,',',').replace(',boot_key,',',')
                H.sql(f"insert into monitor_v2.traffic_boundary(device_id,boot_key,{cols}) select {lit(other)},(select a.boot_key from monitor_v2.boot_anchors a where a.device_id={lit(other)} and a.boot_id=b.boot_id),{select_cols} from monitor_v2.traffic_boundary b where b.device_id={d}",role=False)
            else:
                H.sql(f"insert into monitor_v2.{table}(device_id,{cols}) select {lit(other)},{select_cols} from monitor_v2.{table} b where b.device_id={d}",role=False)
        if dynamic:
            logical_rows=lambda dev:f"select scope,count(*) n,sum(rx_bytes) rx,sum(tx_bytes) tx from monitor_v2.traffic_buckets where device_id={dev} group by scope order by scope"
            assert H.sql(logical_rows(d),role=False)==H.sql(logical_rows(lit(other)),role=False)
            logical_boundaries=lambda dev:f"select c.scope,count(*) n,sum(v.rx_bytes) rx,sum(v.tx_bytes) tx from monitor_v2.traffic_boundary b cross join lateral unnest(b.dynamic_scopes) v join monitor_v2.traffic_scope_catalog c on c.device_id=b.device_id and c.scope_key=v.scope_key where b.device_id={dev} group by c.scope order by c.scope"
            assert H.sql(logical_boundaries(d),role=False)==H.sql(logical_boundaries(lit(other)),role=False)
            for dev in (d,lit(other)):
                assert H.sql(f"select count(*) from monitor_v2.traffic_boundary b cross join lateral unnest(b.dynamic_scopes) v left join monitor_v2.traffic_scope_catalog c on c.device_id=b.device_id and c.scope_key=v.scope_key where b.device_id={dev} and c.scope_key is null",role=False)=='0'

        run_sql(['vacuum (analyze);'],role=False)
        physical=refresh()
        measurements.append({'devices':i+1,'v2_allocated_bytes':physical,'whole_database_bytes':allocation()['database_bytes']})
        check_soft(physical)
        if physical>=335544320:break
    if measurements[-1]['v2_allocated_bytes']<335544320:
        # Pathological metadata ceiling is a distinct stress scenario,
        # not ordinary registration growth. All rows physically allocated.
        for other in devices:
            registration_growth(other,32768,1)
            physical=refresh()
            measurements.append({'devices':len(devices)+1,'ceiling_device':other,'v2_allocated_bytes':physical,'whole_database_bytes':allocation()['database_bytes']})
            check_soft(physical)
            if physical>=335544320:break
    assert soft_checked,measurements
    assert measurements[-1]['v2_allocated_bytes']>=335544320,measurements
    H.sql(ingest(mixed(200002,sent+20000),token),error='storage budget hard limit')
    assert json.loads(H.sql(ingest(batch,token)))==ack
    print(json.dumps({'type':'project-stress','seeded_pool_saturation_passed':True,
                      'actual_soft_shedding_checked':soft_checked,'actual_hard_refusal_and_exact_replay':True,
                      'measurements':measurements,'scope':'additional devices have copied historical billing/rollups; ceiling metadata is pathological fixture, not actual hosted quota or five full live devices'}),flush=True)


def rich_fixture_values(item):
    """Independent reference for the known, validated fixture wire shapes."""
    if item['status'] not in ('valid','partial'):return None,None
    d=item.get('detail',{})
    name=item['stream']
    if name=='pressure':
        psi=d.get('memory_activity',{}).get('psi',[])
        def gauge(scope):
            rows=[x for x in psi if x['resource']=='memory' and x['scope']==scope]
            return rows[0]['avg10'] if len(rows)==1 else None
        return gauge('some'),gauge('full')
    if name=='connectivity':
        probe=d.get('connectivity',{}).get('ipv4',{})
        if not probe.get('available'):return None,None
        return probe.get('latency_ms') if probe.get('reachable') else None, 100 if probe.get('reachable') else 0 if probe.get('reachable') is False else None
    if name=='wifi':
        w=d.get('wifi',{})
        if not w.get('available'):return None,None
        signals=[x['signal_avg_dbm'] for x in w.get('radios',[]) if x.get('stations_available') and x.get('signal_samples',1)>0 and 'signal_avg_dbm' in x]
        busy=[x['survey']['interval_busy_pct'] for x in w.get('radios',[]) if x.get('survey',{}).get('window_s',0)>0 and 'interval_busy_pct' in x['survey']]
        return min(signals,default=None),max(busy,default=None)
    if name=='sqm':
        if d.get('qdisc_status')!='observed':return None,None
        qs=[x for x in d.get('qdiscs',[]) if x['kind']=='cake']
        return tuple(max((q[k] for q in qs if q.get(k) is not None),default=None) for k in ('max_tin_peak_delay_ms','max_tin_avg_delay_ms'))
    f=d.get('firewall',{});count=f.get('conntrack_count');limit=f.get('conntrack_max')
    return count,100*count/limit if count is not None and limit else None


def run(args,cohorts,label):
    device,owner,token=(cohorts[0][0][x] for x in ('device','owner','token'))
    expected={s:[0,0] for s in (['combined',*cohorts[0][0]['scopeIds']] if args.dynamic_uplinks else ('combined','wan','usbwan')[:args.uplinks+1])}
    rich_expected=Counter();rich_values={name:[[],[]] for name in ('pressure','connectivity','wifi','sqm','conntrack')}
    try:
        H.setUpClass()
        if args.fast_autovac:
            # Native background workers do not use the substituted SQL
            # clock. Shorten only the private cluster launcher's sleep;
            # compare both layouts under the identical real launcher.
            H.sql("alter system set autovacuum_naptime='1s'",role=False)
            H.sql("select pg_reload_conf()",role=False)
            for _ in range(50):
                if H.sql("show autovacuum_naptime",role=False)=='1s':break
                time.sleep(.1)
            else:raise AssertionError('private launcher setting did not reload')
        print(json.dumps({'type':'vacuum-settings','variant':label,
           'launcher_naptime':H.sql('show autovacuum_naptime',role=False),
           'relations':json.loads(H.sql("""select jsonb_object_agg(relname,reloptions)
            from pg_class c join pg_namespace n on n.oid=c.relnamespace
            where n.nspname='monitor_v2' and relname in ('observations','receipts','observation_blocks')""",role=False))}),flush=True)
        rich=H.sql("select to_regprocedure('monitor_v2.rich_history_gauges(integer,integer,jsonb)') is not null",role=False)=='t'
        if args.clocked:set_clock(cohorts[0][0]['epoch'])
        H.sql(f"insert into auth.users values({lit(owner)});insert into monitor_v2.devices values({lit(device)},{lit(owner)},'mixed benchmark');"
              f"insert into monitor_v2.credentials(device_id,token_hash) values({lit(device)},{lit(token)})",role=False)
        if args.clocked:reclaim(device)
        H.sql('checkpoint',role=False)
        initial=allocation()['total']
        all_start=lsn()
        first_pruned=False
        for index,(info,batches) in enumerate(cohorts):
            age=args.ages[index]
            boot,producer=info['boot'],info['producer']
            uptime=0 if args.clocked else round(time.time()*1000)-info['epoch']
            if args.clocked:
                set_clock(info['epoch'])
                # Gaps exist only in small smoke runs; one full maintenance
                # convergence covers the gap without mutating receipt times.
                if index:reclaim(device)
            reset=f'update monitor_v2.credentials set window_count=0 where device_id={lit(device)}'
            if not args.clocked:H.sql(reset)
            rolling_reclaim=None
            if args.rolling and index and not args.clocked:
                # Age previously committed receipts by the simulated interval,
                # then reclaim before the next day to allow normal page reuse.
                delta=args.ages[index-1]-age
                H.sql(f"update monitor_v2.receipts set received_at=received_at-interval '{delta} days' where device_id={lit(device)}",role=False)
                rolling_reclaim,_=reclaim(device)
            if index and not args.clocked:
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
                if args.clocked:
                    lines.append(f"select set_config('nicx.fixture_clock','{info['epoch']+batch['sent_uptime_ms']}',false);")
                    if batch['sent_uptime_ms']%300000==0:
                        lines.append("select 'maintenance:'||(monitor_v2.maintenance()->>'busy');")
                else:lines.append(reset+';')
                lines += [r'\timing on',ingest(batch,token)+';',r'\timing off']
                for item in batch['items']:
                    if item['stream'] in rich_values:
                        rich_expected[item['stream']]+=1
                        if rich:
                            for field,value in enumerate(rich_fixture_values(item)):
                                if value is not None:rich_values[item['stream']][field].append(value)
                    if item['stream']!='traffic':
                        continue
                    for scope,values in [('combined',item['values']),*item['detail']['uplinks'].items()]:
                        for i,direction in enumerate(('rx','tx')):
                            if values[direction+'_bytes_delta'] is not None:expected[scope][i]+=int(values[direction+'_bytes_delta'])
            started=time.monotonic()
            replies,timings=measured(lines)
            elapsed=time.monotonic()-started
            if args.clocked:set_clock(info['epoch']+batches[-1]['sent_uptime_ms'])
            ingest_wal=wal(before)
            assert len(replies)==len(batches)
            assert sum(len(r['items']) for r in replies)==n
            assert all(i['status']=='stored' for r in replies for i in r['items']),Counter(i.get('reason',i['status']) for r in replies for i in r['items'])
            assert json.loads(H.sql(ingest(batches[0],token)))==replies[0]
            if args.clocked:pass # native receipts already carry the simulated commit time
            elif args.rolling:
                # Within-day receipt ages reflect actual publication windows;
                # split uploads in the same window share a simulated time.
                values=','.join(f"({lit(b['batch_id'])}::uuid,{(args.minutes*60000-b['sent_uptime_ms'])/1000})" for b in batches)
                run_sql([f"update monitor_v2.receipts r set received_at=statement_timestamp()-make_interval(secs=>v.age) from (values {values}) v(id,age) where r.device_id={lit(device)} and r.batch_id=v.id;"],role=False)
            elif age:
                H.sql(f"update monitor_v2.receipts set received_at=now()-interval '{age} days' where producer_key in (select id from monitor_v2.producers where device_id={lit(device)} and boot_id={lit(boot)})",role=False)
            pre=allocation()
            before_counts=counts()
            reclaim_start=lsn()
            removed,reclaim_ms=reclaim(device)
            reclaim_wal=wal(reclaim_start)
            after_counts=counts()
            if index==0:
                first_boot,first_batch,first_ack=boot,batches[0],replies[0]
            if args.rolling and index and args.ages[0]-age>=3 and not first_pruned:
                if args.clocked:
                    assert H.sql(f"select count(*) from monitor_v2.stream_watermarks where producer_key in (select id from monitor_v2.producers where boot_id={lit(first_boot)})")!='0'
                else:assert rolling_reclaim['observations']>0
                assert json.loads(H.sql(ingest(first_batch,token)))==first_ack
                replay={**first_batch,'batch_id':str(uuid.uuid4()),'items':[x for x in first_batch['items'] if x['stream']=='cpu']}
                assert replay['items']
                if not args.clocked:H.sql(reset)
                assert all(x['reason']=='pruned_identity' for x in json.loads(H.sql(ingest(replay,token)))['items'])
                first_pruned=True
            if not args.rolling and index==0 and age>=3:
                assert removed['observations']>0 and after_counts['observations']<before_counts['observations']
                assert after_counts['receipts']==len(batches)
                assert json.loads(H.sql(ingest(batches[0],token)))==replies[0]
                replay={**batches[0],'batch_id':str(uuid.uuid4()),'items':[x for x in batches[0]['items'] if x['stream']=='cpu']}
                assert replay['items']
                assert all(x['reason']=='pruned_identity' for x in json.loads(H.sql(ingest(replay,token)))['items'])
                first_boot,first_batch=boot,batches[0]
            if args.clocked and index==len(cohorts)-1 and args.ages[0]-age>=8:
                assert H.sql(f"select count(*) from monitor_v2.receipts where batch_id={lit(first_batch['batch_id'])}")=='0'
                expired=json.loads(H.sql(ingest(first_batch,token)))
                assert all(x['status']=='rejected' and x['reason']=='pruned_identity' for x in expired['items']),expired
            if not args.rolling and index==len(cohorts)-1 and args.ages[0]>=3:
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
            days=math.ceil(args.ages[0])+2 if args.clocked else 9 if args.rolling else 7
            for scope,totals in expected.items():
                query=f"select monitor_v2.traffic_summary({lit(device)},date_trunc('day',now(),'UTC')-interval '{days} days',date_trunc('day',now(),'UTC')+interval '1 day',{lit(scope)})"
                data,stats=owner_query(owner,query)
                assert [int(data['rx_bytes_exact']),int(data['tx_bytes_exact'])]==totals,(scope,data,totals)
                assert data['unallocated_all_retained']['rx_bytes'] is None
                assert data['unallocated_all_retained']['tx_bytes'] is None
                billing[scope]=stats
            # Fixed, aligned range keeps repeated read inputs identical.
            raw,raw_stats=owner_query(owner,f"select monitor_v2.raw_history({lit(device)},'cpu',date_trunc('hour',now(),'UTC')-interval '1 day',date_trunc('hour',now(),'UTC')+interval '1 hour',2160)")
            rollup,rollup_stats=owner_query(owner,f"select monitor_v2.rollup_history({lit(device)},'traffic','day',date_trunc('day',now(),'UTC')-interval '{days} days',date_trunc('day',now(),'UTC')+interval '1 day')")
            assert sum(int(r['rx_bytes'] or 0) for r in rollup['rows'])==expected['combined'][0]
            print(json.dumps({'variant':label,'cohort':index+1,'age_days':age,'minutes':args.minutes,
                'observations':n,'requests':len(batches),'wire_bytes':wire,'gzip_fixture_bytes':compressed_wire,'agent_codec_selected_bytes':chosen_wire,'elapsed_s':round(elapsed,3),
                'ingest_timing':timings,'ingest_wal_with_window_resets':ingest_wal,'counts_before_reclaim':before_counts,
                'allocation_before_reclaim':pre,'reclaim':removed,'rolling_pre_reclaim':rolling_reclaim,'reclaim_ms_including_psql':reclaim_ms,
                'reclaim_wal':reclaim_wal,'counts_after_reclaim':after_counts,'vacuum_ms':round(vacuum_ms,3),
                'vacuum_wal':vacuum_wal,'allocation_after_vacuum':post,'vacuum_stats':auto_stats,'retained_detail':detail,'billing_query':billing,
                'raw_query':raw_stats,'raw_rows':len(raw['rows']),'rollup_query':rollup_stats,'exact_bytes':expected,
                **({'expiry_reclaim':expiry_removed} if not args.rolling and index==len(cohorts)-1 and args.ages[0]>=3 else {})}),flush=True)
        if args.rolling:
            assert first_pruned
            if not args.clocked or args.ages[0]<8:assert json.loads(H.sql(ingest(first_batch,token)))==first_ack
            else:assert json.loads(H.sql(ingest(batches[0],token)))==replies[0]
        if rich and args.ages[0]<29:
            for name,code in [('pressure',4),('connectivity',6),('wifi',7),('sqm',8),('conntrack',12)]:
                rows=json.loads(H.sql(f"""select jsonb_agg(t) from (select resolution,sum(sample_count) n,
                    sum(gauge_count) gc,sum(secondary_count) sc,sum(gauge_sum) gs,sum(secondary_sum) ss,
                    min(gauge_min) gmin,max(gauge_max) gmax,min(secondary_min) smin,max(secondary_max) smax
                    from monitor_v2.metric_rollups where device_id={lit(device)} and stream_id={code} group by resolution)t"""))
                assert {r['resolution'] for r in rows}=={'hour','day','week','month','year'},(name,rows)
                for r in rows:
                    assert r['n']==rich_expected[name],(name,r,rich_expected)
                    for prefix,values in zip(('g','s'),rich_values[name]):
                        assert r[prefix+'c']==len(values),(name,r,prefix,len(values))
                        assert math.isclose(r[prefix+'s'],math.fsum(values),rel_tol=1e-10,abs_tol=1e-8),(name,r,prefix)
                        assert r[prefix+'min']==min(values,default=None) and r[prefix+'max']==max(values,default=None),(name,r,prefix)
            print(json.dumps({'type':'rich-ingest-counts','variant':label,'expected':rich_expected,'all_five_tiers_match':True,'independent_numeric_count_sum_extrema_match':True}),flush=True)
        if args.stress:
            bounded_event_stress(device,owner,token,info,batches)
            registration_growth(device)
        if args.full_horizons:populate_horizons(device,owner,list(expected),expected,args.rolling,rich)
        if args.rolling and args.full_horizons:
            # Repeated realistic chart windows after all tiers exist.
            d=lit(device)
            queries={}
            for tier,span in [('hour','30 days'),('day','180 days'),('week','2 years'),('month','5 years'),('year','10 years')]:
                queries[tier]=f"select monitor_v2.rollup_history({d},'cpu',{lit(tier)},date_trunc({lit(tier)},now()-interval '{span}','UTC'),date_trunc({lit(tier)},now(),'UTC')+monitor_v2.tier_span({lit(tier)}))"
            if rich:
                for stream in ('pressure','connectivity','wifi','sqm','conntrack'):
                    for tier,span in [('hour','30 days'),('day','180 days'),('week','2 years'),('month','5 years'),('year','10 years')]:
                        queries[f'{stream}_{tier}']=f"select monitor_v2.rollup_history({d},{lit(stream)},{lit(tier)},date_trunc({lit(tier)},now()-interval '{span}','UTC'),date_trunc({lit(tier)},now(),'UTC')+monitor_v2.tier_span({lit(tier)}))"
            queries['raw']=f"select monitor_v2.raw_history({d},'cpu',now()-interval '1 hour',now(),400)"
            queries['billing_month']=f"select monitor_v2.traffic_summary({d},date_trunc('month',now(),'UTC')-interval '1 month',date_trunc('month',now(),'UTC'),'combined')"
            if args.dynamic_uplinks:
                for scope in expected:
                    if scope!='combined':
                        queries['billing_'+scope]=f"select monitor_v2.traffic_summary({d},date_trunc('month',now(),'UTC')-interval '1 month',date_trunc('month',now(),'UTC'),{lit(scope)})"
            # Fixed three rounds; no selective removal of slow samples.
            # Rotate query order so one timing burst cannot systematically
            # affect the same tier in both variants. Report each round too.
            charts={};snapshots={}
            for round_number in range(3):
                names=list(queries);names=names[round_number:]+names[:round_number]
                for name in names:
                    reply,stats=owner_query(owner,queries[name],51,samples=True)
                    values=stats.pop('sample_ms')
                    entry=charts.setdefault(name,{'sample_ms':[],'round_p95_ms':[]})
                    if name in snapshots:assert reply==snapshots[name],name
                    else:snapshots[name]=reply
                    entry['sample_ms'].extend(values)
                    entry['round_p95_ms'].append(stats['p95_ms'])
                    entry.update({k:v for k,v in stats.items() if k.endswith('_response_bytes')})
            for entry in charts.values():
                values=sorted(entry.pop('sample_ms'));entry.update(count=len(values),
                    median_ms=round(statistics.median(values),3),p95_ms=round(values[math.ceil(len(values)*.95)-1],3))
            print(json.dumps({'type':'full-horizon-charts','variant':label,'queries':charts}),flush=True)
        if args.stress:viewer_egress(device,owner)
        final=allocation()
        if args.raw_reference:
            print(json.dumps({'type':'raw-row-reference','variant':label,**raw_row_reference()}),flush=True)
        print(json.dumps({'variant':label,'initial_allocation':initial,'final_allocation':final['total'],'final_database_bytes':final['database_bytes'],
                          'total_wal_including_fixture_aging':wal(all_start),'final_counts':counts(),
                          'scope':'accelerated native mixed fixture, not wall-clock steady state or hosted','clocked':args.clocked,'ages_days':args.ages}),flush=True)
        if args.project_stress:project_stress(device,owner,token,batches[-1])
    finally:
        H.doClassCleanups()

def main():
    global CLOCKED
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixture',type=Path)
    parser.add_argument('--minutes',type=int,default=120,help='minutes per cohort (10–1440)')
    parser.add_argument('--ages',default='4,2,0',help='descending distinct cohort ages in days, 0–6.9')
    parser.add_argument('--rolling',action='store_true',help='age prior receipts progressively and retain full receipt horizon during allocation gate')
    parser.add_argument('--clocked',action='store_true',help='test-only SQL clock substitution, actual five-minute maintenance cadence; no receipt aging or per-window quota resets')
    parser.add_argument('--fast-autovac',action='store_true',help='private native clocked fixture only: launcher naptime 1s, same for both variants')
    parser.add_argument('--stress',action='store_true',help='exercise retained event caps, registration growth and viewer egress in the same database')
    parser.add_argument('--project-stress',action='store_true',help='after reporting allocation gate, saturate pools and measure additional-device physical guards')
    parser.add_argument('--uplinks',type=int,choices=[1,2,3,4],default=2)
    parser.add_argument('--dynamic-uplinks',action='store_true',help='opaque stable IDs and explicit configured membership')
    parser.add_argument('--full-horizons',action='store_true',help='populate older synthetic billing/rollup rows in the same database after ingest')
    parser.add_argument('--raw-reference',action='store_true',help='compare retained raw allocation against a matched inline JSONB row layout')
    parser.add_argument('--baseline',help='trusted local commit with comparison compact SQL schema')
    args=parser.parse_args()
    CLOCKED=args.clocked
    if not args.dynamic_uplinks and args.uplinks>2:parser.error('3–4 uplinks require --dynamic-uplinks')
    if args.dynamic_uplinks and args.baseline:
        source=subprocess.check_output(['git','show',args.baseline+':v2/schema/compact-billing.sql'],cwd=ROOT,text=True)
        if 'scoped_bucket_value' not in source:parser.error('baseline cannot represent the same dynamic identities')
    if args.fast_autovac and not args.clocked:parser.error('fast-autovac requires the disposable clocked workload')
    try:args.ages=[float(x) for x in args.ages.split(',')]
    except ValueError:parser.error('ages must be comma-separated integer days')
    if not 10<=args.minutes<=1440 or not args.fixture.is_file() or not args.ages or args.ages!=sorted(set(args.ages),reverse=True) or args.ages[-1]!=0 or not all(0<=x<=(14 if args.clocked else 6.9) for x in args.ages):
        parser.error('fixture required; minutes 10–1440; distinct descending ages 0–6.9 ending in 0')
    # First cohort must exercise expiry, not leave uninitialized replay test.
    if args.ages[0]<3:parser.error('first cohort age must be at least 3 days')
    if args.project_stress and not args.stress:parser.error('project stress requires event/retention stress')
    if args.stress and (not args.rolling or not args.full_horizons or args.minutes<5):parser.error('stress requires rolling full horizons')
    if args.clocked and (not args.rolling or any(not x.is_integer() for x in args.ages)):parser.error('clocked requires rolling and whole-day ages')
    end_epoch=int(time.time()*1000)//60000*60000
    cohorts=[workload(args.minutes,args.fixture,0 if args.clocked else age,args.uplinks,
                      end_epoch-int(age*86400000)-args.minutes*60000 if args.clocked else None,args.dynamic_uplinks) for age in args.ages]
    if args.baseline:
        rev=subprocess.check_output(['git','rev-parse','--verify','--end-of-options',args.baseline+'^{commit}'],cwd=ROOT,text=True).strip()
        with tempfile.TemporaryDirectory(prefix='nicx-benchmark-schema-') as temp:
            schema_fixture(Path(temp),rev)
            H.schema_dir=Path(temp)
            run(args,cohorts,'baseline')
        H.schema_dir=ROOT/'v2/schema'
    if args.clocked:
        with tempfile.TemporaryDirectory(prefix='nicx-clocked-schema-') as temp:
            schema_fixture(Path(temp))
            H.schema_dir=Path(temp)
            run(args,cohorts,'candidate')
    else:run(args,cohorts,'candidate')


if __name__=='__main__':
    main()
