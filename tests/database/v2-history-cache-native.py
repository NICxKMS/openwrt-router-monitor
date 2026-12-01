#!/usr/bin/env python3
"""Range cache fences on real PG17, including concurrent retention/erase/read.
Only a disposable socket-only fixture database is used."""
import importlib.util
import json
from pathlib import Path
import subprocess
import unittest
spec=importlib.util.spec_from_file_location('base',Path(__file__).with_name('v2-postgres-races.py'))
base=importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

class HistoryCache(base.PostgreSQLRaces):
    def read(self,raw=False,prior=None,legacy=False):
        d=base.literal(self.device)
        q=(f"select monitor_v2.raw_history({d},'cpu',now()-interval '1 day',now()+interval '1 hour',400"
           if raw else f"select monitor_v2.rollup_history({d},'cpu','day',date_trunc('day',now(),'UTC')-interval '1 day',date_trunc('day',now(),'UTC')+interval '1 day'")
        if prior:
            rev,ep,g,roll=(base.literal(prior[k]) for k in ('revision','retention_epoch','generation','rollup_epoch')) if not raw else (
                base.literal(prior['revision']),base.literal(prior['retention_epoch']),base.literal(prior['generation']),None)
            q+=f",{rev},null,{ep},null,null,null,{g}" if raw else f",{rev},{ep}"+('' if legacy else f",{g},{roll}")
        return q+')'

    def owner_read(self,raw=False,prior=None,legacy=False):
        return json.loads(self.sql(f"set role authenticated;set request.jwt.claim.sub={base.literal(self.owner)};"+self.read(raw,prior,legacy),role=False))

    def cpu(self,seq=1,src=20000,percent=20):
        b=self.batch()
        b['items']=[dict(stream='cpu',seq=seq,source_ms=src,interval_start_ms=src-1000,policy_revision=1,
                         observed_at=None,status='valid',values=dict(cpu_pct=percent,load1=1))]
        return b

    def test_cache_raw_reclaim_and_late_delta(self):
        b=self.cpu()
        ack=json.loads(self.sql(self.ingest(b)))
        first=self.owner_read();raw=self.owner_read(True)
        self.assertEqual(first['rows'][0]['mean'],20)
        self.assertEqual(first['rollup_epoch'],'0')
        self.sql(f"update monitor_v2.receipts set received_at=now()-interval '4 days' where batch_id={base.literal(b['batch_id'])}",role=False)
        result=json.loads(self.sql(base.rpc('reclaim',self.device,5000)))
        self.assertEqual(result['observations'],1)
        self.assertEqual(result['rollups'],0)
        new=self.owner_read(prior=first)
        self.assertFalse(new['reset_required'])
        self.assertEqual(new['rows'],[])
        self.assertNotEqual(new['retention_epoch'],first['retention_epoch'])
        self.assertEqual(new['rollup_epoch'],first['rollup_epoch'])
        self.assertTrue(self.owner_read(prior=first,legacy=True)['reset_required'])
        self.assertTrue(self.owner_read(True,raw)['reset_required'])
        self.assertEqual(json.loads(self.sql(self.ingest(b))),ack)
        self.sql(self.ingest(self.cpu(2,15000,60)))
        late=self.owner_read(prior=new)
        self.assertEqual(late['rows'][0]['mean'],40)
        self.assertEqual(late['rows'][0]['sample_count'],2)
        self.assertEqual(self.owner_read()['rows'],late['rows'])

    def test_cache_rollup_delete_and_erase(self):
        self.sql(self.ingest(self.cpu()))
        first=self.owner_read()
        d=base.literal(self.device)
        # Move an hour bucket out of retention in this synthetic fixture.
        # An unrelated tier deletion still conservatively fences rollup caches.
        self.sql(f"update monitor_v2.metric_rollups set bucket=date_trunc('hour',now()-interval '31 days','UTC') where device_id={d} and resolution='hour'",role=False)
        reclaimed=json.loads(self.sql(base.rpc('reclaim',self.device,5000)))
        self.assertEqual(reclaimed['rollups'],1)
        self.assertTrue(self.owner_read(prior=first)['reset_required'])
        before=self.owner_read()
        intent=json.loads(self.sql(base.rpc('prepare_history_erase',self.owner,self.device)))
        erase=base.rpc('confirm_history_erase',self.owner,self.device,intent['challenge'],intent['revision'])
        result,_=self.race(erase,self.ingest(self.cpu(2,30000,60)))
        self.assertEqual(json.loads(result)['scope'],'history')
        self.assertTrue(self.owner_read(prior=before)['reset_required'])
        self.assertEqual(self.owner_read()['rows'][0]['mean'],60)
        # A replay of the completed erase may not invalidate new data.
        after=self.owner_read()
        self.assertEqual(json.loads(self.sql(erase)),json.loads(result))
        self.assertFalse(self.owner_read(prior=after)['reset_required'])
        self.assertEqual(self.owner_read(prior=after)['rows'],[])

    def test_cache_generation_and_owner_fence(self):
        self.sql(self.ingest(self.cpu()))
        first=self.owner_read()
        raw=self.owner_read(True)
        g=base.uid()
        self.confirm(self.prepare(producer=g),producer=g)
        self.assertTrue(self.owner_read(prior=first)['reset_required'])
        self.assertTrue(self.owner_read(True,raw)['reset_required'])
        other=base.uid()
        self.sql(f"insert into auth.users values({base.literal(other)})",role=False)
        self.sql(f"set role authenticated;set request.jwt.claim.sub={base.literal(other)};"+self.read(prior=first),role=False,error='device not owned')
        self.sql('set role anon;'+self.read(prior=first),role=False,error='permission denied')

    def test_cache_mvcc_read_before_and_after_erase(self):
        self.sql(self.ingest(self.cpu()))
        before=self.owner_read()
        intent=json.loads(self.sql(base.rpc('prepare_history_erase',self.owner,self.device)))
        erase=base.rpc('confirm_history_erase',self.owner,self.device,intent['challenge'],intent['revision'])
        # The first transaction has executed deletion but not committed.
        # A simultaneous read sees a consistent prior MVCC snapshot, not
        # mixed old rows and a new epoch. After commit it must reset.
        observed=[]
        def during(_):
            observed.append(self.owner_read())
        self.race(erase,self.ingest(self.cpu(2,30000,60)),before_release=during)
        self.assertEqual(observed,[before])
        self.assertTrue(self.owner_read(prior=before)['reset_required'])

if __name__=='__main__':
    suite=unittest.TestSuite(HistoryCache(n) for n in dir(HistoryCache) if n.startswith('test_cache_'))
    raise SystemExit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())
