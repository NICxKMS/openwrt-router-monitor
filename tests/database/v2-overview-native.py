#!/usr/bin/env python3
"""Cloud-gap lifecycle and isolated owner overview on disposable PostgreSQL."""
import importlib.util
import json
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location('base',Path(__file__).with_name('v2-postgres-races.py'))
base=importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
class Overview(base.PostgreSQLRaces):
    def test_overview_owner_and_gap(self):
        d=base.literal(self.device);o=base.literal(self.owner)
        self.sql(f"update monitor_v2.device_live set registered_at=now()-interval '1 hour' where device_id={d}")
        self.sql(f"update monitor_v2.maintenance_cursor set last_run_at=now()-interval '6 minutes',last_device=(select device_id from monitor_v2.credentials where device_id<{d} order by device_id desc limit 1)")
        read=f'select monitor_v2.owner_overview({d})'
        def owner_read():
            return json.loads(self.sql(f'set role authenticated;set request.jwt.claim.sub={o};'+read,role=False))
        before=owner_read()
        self.assertEqual(before['maintenance']['status'],'delayed')
        self.assertEqual(before['heartbeat_ms'],60000)
        self.assertIsNone(before['cadence'])
        self.assertEqual(json.loads(self.sql('select monitor_v2.maintenance()'))['device_id'],self.device)
        after=owner_read()
        self.assertEqual(after['maintenance']['status'],'current')
        self.assertIsNotNone(after['maintenance']['gap_detected_at'])
        incidents=f"select count(*) from monitor_v2.alert_incidents where device_id={d} and metric='cloud_gap'"
        self.assertEqual(self.sql(incidents),'1')
        self.sql(f"select monitor_v2.maintain_cloud_gap({d},now()+interval '1 minute')")
        self.assertEqual(self.sql(incidents+" and resolved_at is not null"),'1')
        self.sql(f"select monitor_v2.maintain_cloud_gap({d},now()+interval '2 minutes')")
        self.assertEqual(self.sql(incidents),'1')
        other=base.uid()
        self.sql(f'insert into auth.users values({base.literal(other)})',role=False)
        self.sql(f'set role authenticated;set request.jwt.claim.sub={base.literal(other)};'+read,role=False,error='device not owned')
        self.sql('set role anon;'+read,role=False,error='permission denied')
        self.sql(read,error='permission denied')
        self.sql(f'set role authenticated;set request.jwt.claim.sub={o};select * from monitor_v2.maintenance_cursor',role=False,error='permission denied')
if __name__=='__main__':
    suite=unittest.TestSuite([Overview('test_overview_owner_and_gap')])
    raise SystemExit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())
