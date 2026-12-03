#!/usr/bin/env python3
"""Real PostgreSQL notification authorization/expiry races; local socket only."""
import importlib.util
import json
from pathlib import Path
import unittest
import time

spec=importlib.util.spec_from_file_location('base',Path(__file__).with_name('v2-postgres-races.py'))
base=importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

class NotificationRaces(base.PostgreSQLRaces):
    def lease(self):
        self.sql(base.rpc('set_notification_enabled',self.owner,self.device,True))
        self.incident=base.uid()
        self.sql(f"insert into monitor_v2.alert_incidents(device_id,id,metric,opened_at) values({base.literal(self.device)},{base.literal(self.incident)},'cpu',now())")
        self.row=json.loads(self.sql(base.rpc('claim_notifications',self.owner,1)))[0]
        return self.row

    def authorize(self, owner=None, lease=None):
        return base.rpc('authorize_notification',owner or self.owner,self.device,self.incident,'opened',lease or self.row['lease_id'])

    def finish(self):
        return base.rpc('finish_notification',self.device,self.incident,'opened',self.row['lease_id'],True)

    def test_delivery_authorization_is_owner_and_lease_scoped(self):
        self.lease()
        self.assertEqual(self.sql(self.authorize()),'t')
        self.assertEqual(self.sql(self.authorize(owner=base.uid())),'f')
        self.assertEqual(self.sql(self.authorize(lease=base.uid())),'f')
        for role in ('anon','authenticated'):
            self.sql(f"set role {role};"+self.authorize(),role=False,error='permission denied')
        self.assertEqual(self.sql(self.finish()),'t')
        self.assertEqual(self.sql(self.finish()),'f')
        self.assertEqual(self.sql(self.authorize()),'f')

    def test_delivery_disable_wins_against_authorization(self):
        self.lease()
        _,allowed=self.race(base.rpc('set_notification_enabled',self.owner,self.device,False),self.authorize())
        self.assertEqual(allowed,'f')
        self.assertEqual(self.sql(self.finish()),'f')
        self.sql(base.rpc('set_notification_enabled',self.owner,self.device,True))
        self.assertEqual(self.sql(self.authorize()),'f')

    def test_delivery_revoke_wins_against_authorization(self):
        self.lease()
        _,allowed=self.race(f"select monitor_v2.change_credential({base.literal(self.owner)},{base.literal(self.device)},null)",self.authorize())
        self.assertEqual(allowed,'f')
        self.assertEqual(self.sql(self.finish()),'f')

    def test_delivery_completion_expiry_after_row_lock(self):
        self.lease()
        d=base.literal(self.device)
        self.sql(f"update monitor_v2.notification_outbox set lease_until=clock_timestamp()+interval '3 seconds' where device_id={d}")
        live=f"select lease_until>clock_timestamp() from monitor_v2.notification_outbox where device_id={d}"
        def wait_for_expiry(_):
            self.assertEqual(self.sql(live),'t','lease must be live after waiter blocks')
            deadline=time.monotonic()+5
            while self.sql(live)=='t':
                self.assertLess(time.monotonic(),deadline,'lease did not expire')
                time.sleep(.02)
        _,finished=self.race(f"select 1 from monitor_v2.notification_outbox where device_id={d} for update",self.finish(),before_release=wait_for_expiry)
        self.assertEqual(finished,'f')
        self.assertEqual(self.sql(self.authorize()),'f')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.notification_outbox where device_id={d} and delivered_at is not null"),'0')
        retry=json.loads(self.sql(base.rpc('claim_notifications',self.owner,1)))[0]
        self.assertEqual(retry['attempts'],2)
        self.assertNotEqual(retry['lease_id'],self.row['lease_id'])
        self.assertEqual(self.sql(self.finish()),'f')

    def test_delivery_status_is_owner_scoped_and_exact(self):
        self.lease()
        d=base.literal(self.device)
        self.sql(f"update monitor_v2.notification_enabled set suppressed_count=9007199254740993 where device_id={d}")
        status=base.rpc('notification_status',self.owner,self.device)
        result=json.loads(self.sql(status))
        self.assertEqual(result['suppressed_count'],'9007199254740993')
        self.assertEqual((result['enabled'],result['retained'],result['leased'],result['pending']),(True,1,1,0))
        self.sql(base.rpc('notification_status',base.uid(),self.device),error='device not owned')
        self.sql('set role authenticated;'+status,role=False,error='permission denied')
        self.sql('set role anon;'+status,role=False,error='permission denied')
        self.assertEqual(self.sql(self.finish()),'t')
        self.assertEqual(json.loads(self.sql(status))['provider_accepted'],1)
        self.sql(base.rpc('set_notification_enabled',self.owner,self.device,False))
        result=json.loads(self.sql(status))
        self.assertEqual((result['enabled'],result['retained'],result['suppressed_count']),(False,0,'0'))

if __name__=='__main__':
    suite=unittest.TestSuite(NotificationRaces(name) for name in dir(NotificationRaces) if name.startswith('test_delivery_'))
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    raise SystemExit(not result.wasSuccessful())
