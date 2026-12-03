#!/usr/bin/env python3
"""Cloud-gap lifecycle and isolated owner overview on disposable PostgreSQL."""
import importlib.util
import json
import os
import select
import subprocess
import time
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location('base',Path(__file__).with_name('v2-postgres-races.py'))
base=importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
class Overview(base.PostgreSQLRaces):
    def test_overview_admin_resource_usage(self):
        self.addCleanup(self.sql,f'delete from monitor_v2.devices where id={base.literal(self.device)}',role=False)
        read='select monitor_v2.resource_usage()'
        # Reset only the singleton timestamps in the disposable fixture.
        self.sql('update monitor_v2.maintenance_cursor set last_run_at=null')
        initial=json.loads(self.sql(read))
        self.assertGreater(int(initial['database_bytes']),0)
        self.assertIsNone(initial['v2_allocated_bytes'])
        self.assertIsNone(initial['allocation_measured_at'])
        self.assertFalse(initial['provider_usage_available'])
        actual=json.loads(self.sql('select monitor_v2.maintenance()'))
        after=json.loads(self.sql(read))
        self.assertEqual(after['v2_allocated_bytes'],actual['allocated_bytes'])
        self.assertEqual(after['database_bytes'],self.sql('select pg_database_size(current_database())::text'))
        self.assertIsNotNone(after['allocation_measured_at'])
        self.assertIsNotNone(after['last_maintenance_at'])
        self.assertFalse(after['provider_usage_available'])
        self.assertEqual(json.loads(self.sql(read))['allocation_measured_at'],after['allocation_measured_at'])
        self.sql('set role authenticated;'+read,role=False,error='permission denied')
        self.sql('set role anon;'+read,role=False,error='permission denied')

    def test_overview_maintenance_five_devices_and_jitter(self):
        # This method runs first in the native suite; five registered devices,
        # three expired, one recent and one revoked. Only one reclaim cursor
        # advances, but all supported devices get timely alert maintenance.
        d=base.literal(self.device);owner=base.literal(self.owner)
        devices=[self.device]
        for i in range(4):
            dev,boot,producer=base.uid(),base.uid(),base.uid()
            token=base.uuid.uuid4().hex*2
            l=base.literal
            self.sql(f"insert into monitor_v2.devices values({l(dev)},{owner},'maintenance fixture');insert into monitor_v2.credentials(device_id,token_hash) values({l(dev)},{l(token)})",role=False)
            self.assertTrue(json.loads(self.sql(base.rpc('register_producer',token,dev,boot,producer,60000)))['active'])
            devices.append(dev)
        ids=','.join(map(base.literal,devices))
        self.sql(f"update monitor_v2.device_live set registered_at=now()-interval '1 hour',last_active_receipt_at=now()-interval '10 minutes' where device_id in ({ids})")
        self.sql(f"update monitor_v2.device_live set last_active_receipt_at=now()-interval '1 minute' where device_id={base.literal(devices[3])}")
        self.sql(f"update monitor_v2.credentials set revoked=true where device_id={base.literal(devices[4])}")
        self.sql("update monitor_v2.maintenance_cursor set last_device=null,last_run_at=now()-interval '6 minutes',gap_started_at=null,gap_detected_at=null")
        # Hold the smallest credential lock, simulating an upload that is
        # still committing. Scheduler must not wait on it or open an offline
        # incident from the old receipt. The next invocation checks it.
        busy=min(devices[:3])
        l=base.literal
        holder=subprocess.Popen(self.command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=self.env)
        try:
            holder.stdin.write(f"begin;set role service_role;select 1 from monitor_v2.credentials where device_id={l(busy)} for update;\n\\echo READY\n".encode())
            holder.stdin.flush()
            output=b''; deadline=time.monotonic()+5
            while b'READY\n' not in output:
                remaining=deadline-time.monotonic()
                self.assertTrue(remaining>0 and select.select([holder.stdout],[],[],remaining)[0])
                chunk=os.read(holder.stdout.fileno(),4096)
                self.assertTrue(chunk)
                output+=chunk
            first=json.loads(self.sql("set lock_timeout='500ms';select monitor_v2.maintenance()"))
            self.assertEqual(first['device_id'],min(x for x in devices if x!=busy))
            self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id in ({ids}) and metric='offline' and resolved_at is null"),'2')
            self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={l(busy)}"),'0')
            # The held upload commits its fresh receipt before releasing lock.
            holder.stdin.write(f"update monitor_v2.device_live set last_active_receipt_at=now() where device_id={l(busy)};commit;\n".encode())
            holder.stdin.close()
            self.assertEqual(holder.wait(timeout=5),0,holder.stderr.read().decode())
        finally:
            if holder.poll() is None:
                holder.kill();holder.wait(timeout=5)
            for pipe in (holder.stdin,holder.stdout,holder.stderr):
                if pipe and not pipe.closed:pipe.close()
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id in ({ids}) and metric='cloud_gap'"),'0')
        self.sql("update monitor_v2.maintenance_cursor set last_run_at=now()-interval '10 minutes'")
        second=json.loads(self.sql('select monitor_v2.maintenance()'))
        self.assertNotEqual(second['device_id'],first['device_id'])
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id in ({ids}) and metric='cloud_gap'"),'4')
        self.sql('select monitor_v2.maintenance()')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id in ({ids}) and metric='cloud_gap'"),'4')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id in ({ids}) and metric='cloud_gap' and resolved_at is null"),'0')
        # Remove only this test's synthetic devices so other overview fixture
        # tests retain their independent single-device assumptions.
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={base.literal(busy)} and metric='offline'"),'0')
        self.sql(f"delete from monitor_v2.devices where id in ({ids})",role=False)

    def test_overview_owner_and_gap(self):
        d=base.literal(self.device);o=base.literal(self.owner)
        self.sql(f"update monitor_v2.device_live set registered_at=now()-interval '1 hour' where device_id={d}")
        self.sql(f"update monitor_v2.maintenance_cursor set last_run_at=now()-interval '10 minutes',last_device=(select device_id from monitor_v2.credentials where device_id<{d} order by device_id desc limit 1)")
        read=f'select monitor_v2.owner_overview({d})'
        def owner_read():
            return json.loads(self.sql(f'set role authenticated;set request.jwt.claim.sub={o};'+read,role=False))
        self.sql("update monitor_v2.maintenance_cursor set last_run_at=now()-interval '6 minutes'")
        self.assertEqual(owner_read()['maintenance']['status'],'current')
        self.sql("update monitor_v2.maintenance_cursor set last_run_at=now()-interval '8 minutes'")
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
    def test_overview_typed_current_observations(self):
        d=base.literal(self.device);o=base.literal(self.owner)
        batch=self.batch()
        def item(stream,seq,detail,status='partial'):
            return dict(stream=stream,seq=seq,source_ms=20000,interval_start_ms=None,
                        policy_revision=7,observed_at=None,status=status,detail=detail)
        batch['items']+=[
            item('structural',1,dict(kind='timezone',payload=dict(zone='Asia/Kolkata')),'valid'),
            item('pressure',1,dict(memory_activity=dict(psi=[dict(resource='memory',scope='some',avg10=0),dict(resource='memory',scope='full',avg10=2.5)]))),
            item('connectivity',1,dict(connectivity=dict(ipv4=dict(available=True,reachable=True,latency_ms=0)))),
            item('sqm',1,dict(qdisc_status='observed',qdiscs=[dict(kind='cake',max_tin_peak_delay_ms=8,max_tin_avg_delay_ms=2)])),
            item('agent_health',1,dict(queue_record_count=2,queue_oldest_age_ms=1000,queue_allocated_kb=16,adaptive_active=0,local_loss_count=0,skipped_slots=0,server_rejected_count=0)),
        ]
        ack=json.loads(self.sql(self.ingest(batch)))
        self.assertTrue(all(i['status']=='stored' for i in ack['items']),ack)
        read=lambda:json.loads(self.sql(f'set role authenticated;set request.jwt.claim.sub={o};select monitor_v2.owner_overview({d})',role=False))
        result=read();pk=result['live']['active_producer_key'];summ=result['live']['summary']
        self.assertEqual(result['router_timezone']['zone'],'Asia/Kolkata')
        self.assertEqual(result['router_timezone']['producer_key'],pk)
        self.assertEqual(summ['traffic']['interval_start_ms'],0)
        self.assertEqual(summ['traffic']['values']['rx_bytes_delta'],'123')
        self.assertEqual(summ['pressure']['policy_revision'],7)
        self.assertEqual(summ['pressure']['selective'],dict(psi_some_avg10=0,psi_full_avg10=2.5))
        self.assertEqual(summ['connectivity']['selective'],dict(ipv4_latency_ms=0,ipv4_reachable=True))
        self.assertEqual(summ['sqm']['selective'],dict(cake_peak_delay_ms=8,cake_avg_delay_ms=2))
        self.assertEqual(summ['agent_health']['selective'],dict(queue_record_count=2,queue_oldest_age_ms=1000,queue_allocated_kb=16,adaptive_active=False,local_loss_count=0,skipped_slots=0,server_rejected_count=0))
        new=base.uid();self.confirm(self.prepare(producer=new),producer=new)
        after=read()
        self.assertIsNone(after['router_timezone'])
        self.assertIsNone(after['live']['summary']['agent_health']['selective'])
        self.assertEqual(after['live']['summary']['agent_health']['producer_key'],pk)

if __name__=='__main__':
    suite=unittest.TestSuite(Overview(n) for n in dir(Overview) if n.startswith('test_overview_'))
    raise SystemExit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())
