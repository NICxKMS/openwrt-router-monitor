#!/usr/bin/env python3
"""Disposable PostgreSQL history erase races; no hosted connection."""
import importlib.util
import json
from pathlib import Path
import time
import unittest
spec=importlib.util.spec_from_file_location('base',Path(__file__).with_name('v2-postgres-races.py'))
base=importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

class HistoryErase(base.PostgreSQLRaces):
    def intent(self):
        return json.loads(self.sql(base.rpc('prepare_history_erase',self.owner,self.device)))
    def erase(self,i):
        return base.rpc('confirm_history_erase',self.owner,self.device,i['challenge'],i['revision'])
    def observations(self):
        return int(self.sql(f"select count(*) from monitor_v2.observations o join monitor_v2.producers p on p.id=o.producer_key where p.device_id={base.literal(self.device)}",role=False))
    def test_history_ingest_wins(self):
        batch=self.batch()
        first,second=self.race(self.ingest(batch),self.erase(self.intent()))
        self.assertEqual(json.loads(first)['items'][0]['status'],'stored')
        self.assertEqual(json.loads(second)['scope'],'history')
        self.assertEqual(self.observations(),0)
        self.assertEqual(json.loads(self.sql(self.ingest(batch))),json.loads(first))
        batch['batch_id']=base.uid()
        self.assertEqual(json.loads(self.sql(self.ingest(batch)))['items'][0]['reason'],'pruned_identity')
    def test_history_erase_wins(self):
        batch=self.batch()
        i=self.intent()
        first,second=self.race(self.erase(i),self.ingest(batch))
        self.assertEqual(json.loads(second)['items'][0]['status'],'stored')
        self.assertEqual(self.observations(),1)
        self.assertEqual(json.loads(self.sql(self.erase(i))),json.loads(first))
        self.assertEqual(self.observations(),1)
    def test_history_double_confirmation(self):
        self.sql(self.ingest(self.batch()))
        i=self.intent()
        first,second=self.race(self.erase(i),self.erase(i))
        self.assertEqual(json.loads(first),json.loads(second))
        self.assertEqual(self.observations(),0)
    def test_history_rotation_wins(self):
        i=self.intent()
        self.race(base.rpc('change_credential_cas',self.owner,self.device,1,base.uuid.uuid4().hex*2),self.erase(i),error='erase confirmation changed or expired')
    def test_history_expiry_after_wait(self):
        i=self.intent()
        d=base.literal(self.device)
        self.sql(f"update monitor_v2.device_erase_intents set expires_at=clock_timestamp()+interval '500 milliseconds' where device_id={d}")
        self.race(f'select 1 from monitor_v2.credentials where device_id={d} for update',self.erase(i),error='erase confirmation changed or expired',before_release=lambda _:time.sleep(.65))
    def test_history_reclaim_race(self):
        self.sql(self.ingest(self.batch()))
        i=self.intent()
        self.race(self.erase(i),base.rpc('reclaim',self.device,100))
        self.assertEqual(self.observations(),0)
    def test_history_dynamic_billing_survives_history_erase_and_retention(self):
        d,b=map(base.literal,(self.device,self.boot))
        scope='uplink:'+'a'*32
        scope2='uplink:'+'b'*32
        l=base.literal
        batch=self.batch()
        item=batch['items'][0]
        item['detail']={'uplink_scope_ids':[scope,scope2],
          'uplinks':{scope:{'ifindex':4,'rx_bytes_delta':'123','tx_bytes_delta':'0'}}}
        item['status']='partial'
        item['values']={'rx_bytes_delta':None,'tx_bytes_delta':None}
        ack=json.loads(self.sql(self.ingest(batch)))
        self.assertEqual(ack['items'][0]['status'],'stored')
        catalog=lambda:json.loads(self.sql(f"select jsonb_object_agg(scope,scope_key) from monitor_v2.traffic_scope_catalog where device_id={d}"))
        identities=catalog()
        self.assertEqual(set(identities),{scope,scope2})
        self.sql(base.rpc('set_billing_policy',self.owner,self.device,0,8,'UTC',75,scope))
        ledger=lambda: self.sql(f"select scope,sum(rx_bytes)::text,sum(tx_bytes)::text from monitor_v2.traffic_unallocated where device_id={d} group by scope order by scope")
        self.assertEqual(ledger(),scope+'|123|0')
        result=json.loads(self.sql(self.erase(self.intent())))
        self.assertEqual(result['scope'],'history')
        self.assertEqual(self.observations(),0)
        self.assertEqual(ledger(),scope+'|123|0')
        self.assertEqual(catalog(),identities)
        self.assertEqual(self.sql(f"select quota_gb from monitor_v2.billing_policies where device_id={d} and scope={l(scope)}"),'75')
        self.assertEqual(json.loads(self.sql(self.ingest(batch))),ack)
        resealed={**batch,'batch_id':base.uid()}
        self.assertEqual(json.loads(self.sql(self.ingest(resealed)))['items'][0]['reason'],'pruned_identity')
        # Expire one physical historical packed row (all scopes), but not
        # the current uncertain-clock byte ledger or the retained identities.
        self.sql(f"select monitor_v2.account_traffic({d},{b},100000,110000,1,2,now()-interval '401 days',now()-interval '401 days'+interval '10 seconds',now(),{l(scope)})")
        self.sql(f"select monitor_v2.store_boundary({d},{b},100000,now()-interval '401 days',now()-interval '401 days'+interval '10 seconds',10000,1,2,{l(scope2)})")
        old=self.sql(f"select count(*) from monitor_v2.traffic_bucket_sets where device_id={d}")
        self.assertGreater(int(old),0)
        self.sql(base.rpc('reclaim',self.device,5000))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_bucket_sets where device_id={d}"),'0')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_boundary where device_id={d}"),'0')
        self.assertEqual(ledger(),scope+'|123|0')
        self.assertEqual(catalog(),identities)
        # A different owner's same textual scope gets a different surrogate.
        foreign_owner,foreign=base.uid(),base.uid()
        self.sql(f"insert into auth.users values({l(foreign_owner)});insert into monitor_v2.devices values({l(foreign)},{l(foreign_owner)},'foreign');insert into monitor_v2.traffic_scope_catalog(device_id,scope,first_received_at) values({l(foreign)},{l(scope)},now())",role=False)
        foreign_key=int(self.sql(f"select scope_key from monitor_v2.traffic_scope_catalog where device_id={l(foreign)}"))
        self.assertNotEqual(foreign_key,identities[scope])
        self.assertEqual(self.sql(f"set role authenticated;set request.jwt.claim.sub={l(self.owner)};select count(*) from monitor_v2.traffic_scope_catalog where device_id={l(foreign)}",role=False),'0')
        erase=json.loads(self.sql(base.rpc('prepare_device_erase',self.owner,self.device)))
        self.sql(base.rpc('confirm_device_erase',self.owner,self.device,erase['challenge'],erase['revision']))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_scope_catalog where device_id={d}"),'0')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_unallocated where device_id={d}"),'0')
        self.assertEqual(self.sql(f"select scope_key from monitor_v2.traffic_scope_catalog where device_id={l(foreign)}"),str(foreign_key))

    def test_history_populated_atomic_cost(self):
        # Synthetic SQL sizing fixture: 520k observations and 26k receipts,
        # not wire-replayed production data or a full export soak.
        d=base.literal(self.device)
        self.sql(f"""insert into monitor_v2.receipts(device_id,producer_key,batch_id,fingerprint,disposition,received_at)
          select {d},p.id,gen_random_uuid(),decode(repeat('ab',32),'hex'),'{{}}',now()
          from monitor_v2.producers p cross join generate_series(1,26000) n where p.device_id={d};
          insert into monitor_v2.observation_blocks(id,first_effective_at,last_effective_at,items)
          select id,now(),now(),'[]' from monitor_v2.receipts where device_id={d};
          insert into monitor_v2.observations(producer_key,seq,source_ms,policy_revision,effective_at,receipt_key,stream_id,clock_quality,status,fingerprint)
          select producer_key,row_number() over(order by id,n),row_number() over(order by id,n)*1000,1,now(),id,1,1,1,decode(repeat('ab',32),'hex')
          from monitor_v2.receipts cross join generate_series(1,20) n where device_id={d}""",role=False)
        self.assertEqual(self.observations(),520000)
        owner_sql=f"set role authenticated;set request.jwt.claim.sub={base.literal(self.owner)};"
        page_query=lambda after,snapshot: owner_sql+f"select monitor_v2.device_export_page({d},'observations',{after},{snapshot},100)"
        start=time.monotonic()
        first=json.loads(self.sql(page_query('null','null'),role=False))
        first_ms=(time.monotonic()-start)*1000
        self.assertEqual(len(first['rows']),100)
        self.assertTrue(first['has_more'])
        cursor=first['next']
        cursor[-1]='519900'
        snapshot=base.literal(json.dumps(first['snapshot']))
        start=time.monotonic()
        last=json.loads(self.sql(page_query(base.literal(json.dumps(cursor)),snapshot),role=False))
        last_ms=(time.monotonic()-start)*1000
        self.assertEqual(len(last['rows']),100)
        self.assertEqual(last['rows'][-1]['seq'],'520000')
        self.assertFalse(last['has_more'])
        print(f'Populated export: first/deep 100-row page {first_ms:.1f}/{last_ms:.1f} ms; {len(json.dumps(first).encode())}/{len(json.dumps(last).encode())} JSON bytes; local psql startup included',flush=True)
        i=self.intent()
        started=time.monotonic()
        result=json.loads(self.sql(self.erase(i)))
        elapsed=time.monotonic()-started
        print(f'Populated history erase: 520000 observations, 26000 blocks; {elapsed:.3f}s including local psql startup',flush=True)
        self.assertEqual(result['scope'],'history')
        self.assertEqual(self.observations(),0)
        stale=json.loads(self.sql(page_query(base.literal(json.dumps(first['next'])),snapshot),role=False))
        self.assertTrue(stale['reset_required'])
        self.assertEqual(self.sql(f'select count(*) from monitor_v2.receipts where device_id={d}',role=False),'26000')
        self.assertEqual(self.sql(f'select max(w.pruned_seq) from monitor_v2.stream_watermarks w join monitor_v2.producers p on p.id=w.producer_key where p.device_id={d}',role=False),'520000')
if __name__=='__main__':
    suite=unittest.TestSuite(HistoryErase(n) for n in dir(HistoryErase) if n.startswith('test_history_'))
    raise SystemExit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())
