#!/usr/bin/env python3
"""Disposable local PostgreSQL V2 erase races; never connects to hosted DB."""
import importlib.util
import json
from pathlib import Path
import unittest
import time

spec=importlib.util.spec_from_file_location('base',Path(__file__).with_name('v2-postgres-races.py'))
base=importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

class EraseRaces(base.PostgreSQLRaces):
    def intent(self):
        return json.loads(self.sql(base.rpc('prepare_device_erase',self.owner,self.device)))
    def erase(self,intent):
        return base.rpc('confirm_device_erase',self.owner,self.device,intent['challenge'],intent['revision'])
    def assert_absent(self):
        d=base.literal(self.device)
        for table,col in [('devices','id'),('credentials','device_id'),('producers','device_id'),('receipts','device_id'),('metric_rollups','device_id'),('traffic_unallocated','device_id'),('device_live','device_id'),('device_erase_intents','device_id')]:
            self.assertEqual(self.sql(f'select count(*) from monitor_v2.{table} where {col}={d}',role=False),'0',table)
        self.sql(base.rpc('check_credential',self.token,self.device),error='invalid credential')
    def test_erase_wins_against_ingest(self):
        intent=self.intent()
        first,_=self.race(self.erase(intent),self.ingest(self.batch()),error='invalid credential')
        self.assertEqual(json.loads(first),{'ok':True,'device_id':self.device})
        self.assert_absent()
    def test_erase_after_inflight_commit_removes_that_history(self):
        intent=self.intent()
        first,second=self.race(self.ingest(self.batch()),self.erase(intent))
        self.assertEqual(json.loads(first)['items'][0]['status'],'stored')
        self.assertEqual(json.loads(second),{'ok':True,'device_id':self.device})
        self.assert_absent()
    def test_erase_fails_after_rotation(self):
        intent=self.intent()
        self.race(base.rpc('change_credential_cas',self.owner,self.device,1,base.uuid.uuid4().hex*2),self.erase(intent),error='erase confirmation changed or expired')
        self.assertEqual(json.loads(self.sql(base.rpc('credential_status',self.owner,self.device)))['revision'],'2')
    def test_erase_checks_expiry_after_wait(self):
        intent=self.intent()
        d=base.literal(self.device)
        self.sql(f"update monitor_v2.device_erase_intents set expires_at=clock_timestamp()+interval '500 milliseconds' where device_id={d}")
        self.race(f'select 1 from monitor_v2.credentials where device_id={d} for update',self.erase(intent),error='erase confirmation changed or expired',before_release=lambda _:time.sleep(.65))
        self.assertEqual(json.loads(self.sql(base.rpc('credential_status',self.owner,self.device)))['revision'],'1')
    def test_erase_wins_against_registration(self):
        intent=self.intent()
        self.race(self.erase(intent),self.prepare_query(base.uid(),base.uid()),error='invalid credential')
        self.assert_absent()

if __name__=='__main__':
    # Select new tests only, not the 31 inherited base fixtures.
    suite=unittest.TestSuite(EraseRaces(name) for name in dir(EraseRaces) if name.startswith('test_erase_'))
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    raise SystemExit(not result.wasSuccessful())
