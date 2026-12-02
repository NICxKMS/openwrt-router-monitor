#!/usr/bin/env python3
"""Owner label metadata and concurrent admission in disposable PG17."""
import importlib.util
import json
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import unittest
spec=importlib.util.spec_from_file_location('base',Path(__file__).with_name('v2-postgres-races.py'))
base=importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
class OwnerLabels(base.PostgreSQLRaces):
    def label(self,key,expected,name):
        return 'select monitor_v2.set_client_name('+','.join('null' if v is None else base.literal(v) for v in (self.owner,self.device,key,expected,name))+')'
    def test_label_concurrency(self):
        d=base.literal(self.device)
        self.sql(f"insert into monitor_v2.client_names select {d},lpad(to_hex(i),32,'0'),'fixture' from generate_series(1,255) i")
        def write(key):
            try:
                return json.loads(self.sql(self.label(key,None,'New')))['client_id']
            except AssertionError as err:
                self.assertIn('client name quota',str(err))
                return None
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(write,['a'*32,'b'*32]))
        self.assertEqual(sum(x is not None for x in results),1)
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.client_names where device_id={d}"),'256')
    def test_label_owner_and_rename(self):
        d=base.literal(self.device);o=base.literal(self.owner)
        cmd=base.rpc('rename_device',self.owner,self.device,'fixture','Renamed')
        self.assertEqual(json.loads(self.sql(cmd)),{'device_id':self.device,'name':'Renamed'})
        self.assertEqual(json.loads(self.sql(cmd))['name'],'Renamed')
        self.sql(base.rpc('rename_device',self.owner,self.device,'fixture','Stale'),error='device name changed')
        key='a'*32
        self.sql(self.label(key,None,'Laptop'))
        self.sql(self.label(key,None,'Other'),error='client name changed')
        other=base.uid();self.sql(f"insert into auth.users values({base.literal(other)})",role=False)
        self.sql(base.rpc('set_client_name',other,self.device,key,'Laptop','Other'),error='device not owned')
        self.assertEqual(self.sql(f"set role authenticated;set request.jwt.claim.sub={o};select name from monitor_v2.client_names where device_id={d}",role=False),'Laptop')
        self.assertEqual(self.sql(f"set role authenticated;set request.jwt.claim.sub={base.literal(other)};select count(*) from monitor_v2.client_names where device_id={d}",role=False),'0')
        self.sql(f"set role authenticated;set request.jwt.claim.sub={o};"+cmd,role=False,error='permission denied')
        self.sql(self.label(key,'Laptop',None))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.client_names where device_id={d}"),'0')
if __name__=='__main__':
    suite=unittest.TestSuite(OwnerLabels(n) for n in dir(OwnerLabels) if n.startswith('test_label_'))
    raise SystemExit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())
