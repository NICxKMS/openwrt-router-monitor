#!/usr/bin/env python3
"""Measure a conservative registration metadata ceiling in a private native DB.

Synthetic maximum: one distinct boot/producer per identity, all 21 stream
watermark rows per producer. Not a churn simulation, hosted quota, or actual
router measurement. No database URL accepted; uses the existing isolated harness.
"""
import importlib.util
import json
from pathlib import Path
import statistics
import time

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('fixture',ROOT/'tests/database/v2-postgres-races.py')
fixture=importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
H=fixture.PostgreSQLRaces
lit,rpc,uid=fixture.literal,fixture.rpc,fixture.uid


def allocation():
    return json.loads(H.sql("""select jsonb_object_agg(c.relname,pg_total_relation_size(c.oid))
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='monitor_v2' and c.relname in ('boot_anchors','producers','stream_watermarks')"""))


def timed(query, repeat=9):
    durations=[]
    for _ in range(repeat):
        start=time.monotonic()
        H.sql(query)
        durations.append((time.monotonic()-start)*1000)
    return {'median_ms_including_psql':round(statistics.median(durations),3),
            'max_ms_including_psql':round(max(durations),3),'runs':repeat}


def main():
    try:
        H.setUpClass()
        owner,device,boot,producer=map(lambda _:uid(),range(4))
        token='f'*64
        d,b=lit(device),lit(boot)
        H.sql(f"insert into auth.users values({lit(owner)});insert into monitor_v2.devices values({d},{lit(owner)},'capacity fixture');"
              f"insert into monitor_v2.credentials(device_id,token_hash) values({d},{lit(token)})",role=False)
        reg=rpc('register_producer',token,device,boot,producer,10000)
        assert json.loads(H.sql(reg))['active']
        status=rpc('registration_status',owner,device)
        base=allocation()
        base_timing=timed(status)
        # Fixture-only writes, not normal admission. Bound at the actual
        # selected lifetime ceiling and maximum logical stream count.
        started=time.monotonic()
        H.sql(f"""with anchors as (
            insert into monitor_v2.boot_anchors(device_id,boot_id,estimated_boot_at)
            select {d},gen_random_uuid(),now()-interval '1 day' from generate_series(1,32767)
            returning device_id,boot_id)
            insert into monitor_v2.producers(device_id,boot_id,producer_id)
            select device_id,boot_id,gen_random_uuid() from anchors""",role=False)
        H.sql(f"""insert into monitor_v2.stream_watermarks(producer_key,stream_id,pruned_seq)
            select p.id,s,100 from monitor_v2.producers p cross join generate_series(1,21) s where p.device_id={d}""",role=False)
        H.sql('vacuum (analyze)',role=False)
        elapsed=time.monotonic()-started
        after=allocation()
        s=json.loads(H.sql(status))
        assert s['lifetime_used']==s['lifetime_limit']==32768
        assert H.sql('select count(*) from monitor_v2.stream_watermarks')=='688128'
        H.sql(rpc('register_producer',token,device,uid(),uid(),10000),error='registration identity quota')
        assert json.loads(H.sql(reg))['active']
        query=f"select exists(select 1 from monitor_v2.producers where device_id={d} order by boot_id,producer_id offset 32767 limit 1)"
        print(json.dumps({'identities':32768,'watermarks':688128,'baseline_bytes':base,'ceiling_bytes':after,
                          'ceiling_total_bytes':sum(after.values()),'fixture_build_and_vacuum_s':round(elapsed,3),
                          'baseline_owner_status':base_timing,'ceiling_owner_status':timed(status),
                          'ceiling_lookup':timed(query),'known_retry':timed(reg),
                          'scope':'synthetic per-device worst-case identity, anchor and watermark allocation only; no traffic guards, other schema or hosted quota'},indent=2))
    finally:
        H.doClassCleanups()


if __name__=='__main__':
    main()
