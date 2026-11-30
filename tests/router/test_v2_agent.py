"""Native BusyBox/jshn tests for experimental V2 spool and collector runtime."""
import json
from pathlib import Path
import subprocess
import unittest
import test_envelope

class V2Agent(unittest.TestCase):
    def setUp(self):
        if not (test_envelope.STAGING/'bin/jshn').exists(): self.skipTest('native jshn required')
        self.fixture=test_envelope.Envelope('test_live_host_collectors_produce_bounded_sample')
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.state=self.fixture.state

    def shell(self,body):
        return self.fixture.shell(r'''
. "$NICX_LIB/agent-v2.sh"
endpoint=https://fixture.example.org
boot_id=22222222-2222-4222-8222-222222222222
v2_init || exit 11
printf 'cpu 60000 12 4096 k\nmemory 60000 12 1024 k\ntraffic 60000 12 4096 a\nwifi 120000 8 12288 n\n' > "$STATE/limits"
''' + body)

    def test_count_scheduler_matches_fractional_slots_and_independent_phase(self):
        result=self.shell(r'''
for t in 0 8570 8571 17142 59999 60000 68571;do v2_slot 60000 10000 7 "$t";echo "$slot";done
for t in 0 60000 68000 120000;do v2_slot 60000 17000 0 "$t";echo "$slot";done
''')
        self.assertEqual(result.splitlines(),['0','0','8571','17142','51428','60000','68571','0','51000','68000','119000'])

    def test_pending_is_immutable_and_ack_requires_every_identity(self):
        self.shell(r'''
v2_emit cpu 10000 0 valid ',"values":{"cpu_pct":0,"load1":0}' || exit 12
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"123","tx_bytes_delta":"0"}' || exit 13
v2_emit wifi 30000 null valid ',"detail":{"stations":[]}' || exit 14
now_ms=60000;v2_seal || exit 15
cp "$STATE/pending" "$STATE/original"
now_ms=120000;v2_seal || exit 16
cmp -s "$STATE/pending" "$STATE/original" || exit 17
''')
        batch=json.loads((self.state/'pending').read_text())
        self.assertEqual([i['stream'] for i in batch['items']],['traffic','cpu'])
        response={'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],
                  'items':[{'stream':i['stream'],'seq':i['seq'],'status':'stored'} for i in batch['items']]}
        (self.state/'response').write_text(json.dumps({**response,'items':response['items'][:1]}))
        self.shell('v2_ack && exit 18; test -s "$STATE/pending"')
        self.assertEqual(len(list((self.state/'spool').glob('*'))),3)
        (self.state/'response').write_text(json.dumps(response))
        self.shell('v2_ack || exit 19; test ! -e "$STATE/pending"')
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)

    def test_restart_preserves_producer_and_sequence_but_resets_baselines(self):
        self.shell(r'''
v2_emit cpu 10000 null partial ',"values":{"cpu_pct":null,"load1":1}' || exit 20
echo baseline > "$STATE/cpu.previous"
''')
        producer=(self.state/'producer').read_text()
        self.shell(r'''
test ! -e "$STATE/cpu.previous" || exit 21
v2_emit cpu 20000 null partial ',"values":{"cpu_pct":null,"load1":1}' || exit 22
''')
        self.assertEqual((self.state/'producer').read_text(),producer)
        self.assertEqual(sorted(json.loads(p.read_text())['seq'] for p in (self.state/'spool').glob('*')),[1,2])

    def test_native_core_collectors_produce_v2_envelope(self):
        self.shell(r'''
v2_capture cpu || exit 23
v2_capture memory || exit 24
v2_capture traffic || exit 25
v2_now;now_ms=$((now_ms+60000));v2_seal || exit 26
''')
        batch=json.loads((self.state/'pending').read_text())
        self.assertEqual({i['stream'] for i in batch['items']},{'cpu','memory','traffic'})
        self.assertTrue(all(i['source_ms']<=batch['sent_uptime_ms'] for i in batch['items']))
        self.assertIsNone(next(i for i in batch['items'] if i['stream']=='traffic')['values']['rx_bytes_delta'])

    def test_queue_pressure_cannot_evict_pending_files(self):
        self.shell(r'''
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 30
now_ms=60000;v2_seal || exit 31
queue_limit=12288
for i in 1 2 3 4 5 6;do v2_emit wifi 60000 null valid ',"detail":{"stations":[]}' || exit 32;done
while read -r name;do test -f "$STATE/spool/$name" || exit 33;done < "$STATE/selected"
test -s "$STATE/lost"
''')
        self.assertTrue((self.state/'pending').exists())
        self.assertGreater(int((self.state/'lost').read_text()),0)

    def test_slow_collector_keeps_its_source_timestamp(self):
        self.shell(r'''
v2_capture_slow wifi || exit 40
v2_finish_slow wifi || exit 41
''')
        items=[json.loads(p.read_text()) for p in (self.state/'spool').glob('*')]
        self.assertEqual(len(items),1)
        self.assertEqual(items[0]['source_ms'],round(items[0]['detail']['wifi_uptime_s']*1000))
        self.assertEqual(items[0]['status'],'partial')


    def test_empty_heartbeat_and_rejected_ack(self):
        self.shell(r'''
now_ms=60000;v2_seal 1 || exit 50
''')
        batch=json.loads((self.state/'pending').read_text())
        self.assertEqual(batch['items'],[])
        (self.state/'response').write_text(json.dumps({'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],'items':[]}))
        self.shell('v2_ack || exit 51')
        self.shell(r'''
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 52
now_ms=60000;v2_seal || exit 53
''')
        batch=json.loads((self.state/'pending').read_text())
        (self.state/'response').write_text(json.dumps({'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],'items':[{'stream':'traffic','seq':batch['items'][0]['seq'],'status':'rejected','reason':'traffic_overlap'}]}))
        self.shell('v2_ack || exit 54')
        self.assertEqual((self.state/'last_rejected').read_text().strip(),'1')

    def test_event_import_and_structural_change_suppression(self):
        self.shell(r'''
printf 'logs 60000 100 2048 n\ncritical 15000 16 2048 c\nstructural 60000 8 16384 n\n' >> "$STATE/limits"
logs_enabled=1
printf '{"uptime_s":10,"observed_at":null,"severity":2,"service":"kernel","message":"fixture critical","count":3,"first_at":null,"last_at":null}\n' > "$STATE/logs/1.ready"
v2_import_logs
v2_structural_emit timezone '{"zone":"Asia/Kolkata"}' || exit 55
v2_structural_emit timezone '{"zone":"Asia/Kolkata"}' || exit 56
v2_structural_emit timezone '{"zone":"UTC"}' || exit 57
''')
        items=[json.loads(p.read_text()) for p in (self.state/'spool').glob('*')]
        self.assertEqual(len(items),3)
        log=next(i for i in items if i['stream']=='critical')
        self.assertEqual(log['detail']['count'],3)
        self.assertNotIn('first_at',log['detail'])
        self.assertEqual(len([i for i in items if i['stream']=='structural']),2)

if __name__=='__main__':
    unittest.main()
