"""Historical shell V2 spool and collector regression oracle; not the native C daemon."""
import json
import fcntl
import time
import os
import signal
from pathlib import Path
import subprocess
import tempfile
import hashlib
import unittest
import test_envelope
from historical_collectors import materialize_library

class V2Agent(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (test_envelope.STAGING/'bin/jshn').exists():
            raise unittest.SkipTest('native jshn required')
        cls._historical = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls._historical.cleanup)
        cls.reference_lib = materialize_library(
            test_envelope.ROOT, Path(cls._historical.name) / 'library')

    def setUp(self):
        self.fixture=test_envelope.Envelope('test_live_host_collectors_produce_bounded_sample')
        self.fixture.reference_lib = self.reference_lib
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.state=self.fixture.state
        self.fixture.write_tool('uci',r"""#!/bin/sh
case "$*" in
 *nicx-telemetry.main.logs_enabled) [ ! -e "$NICX_STATE/fixture-log-consent-off" ] && echo 1;;
 *nicx-telemetry.main.diagnostics_enabled|*nicx-telemetry.main.v2_remote_diagnostics)
    [ ! -e "$NICX_STATE/fixture-consent-off" ] && echo 1;;
 *)exit 1;;
esac
""")

    def shell(self,body,crash=False):
        script=r'''
. "$NICX_LIB/agent-v2.sh"
endpoint=https://fixture.example.org
boot_id=22222222-2222-4222-8222-222222222222
v2_init || exit 11
printf 'cpu 60000 12 4096 k\nmemory 60000 12 1024 k\ntraffic 60000 12 4096 a\nwifi 120000 8 12288 n\n' > "$STATE/limits"
''' + body
        if not crash:return self.fixture.shell(script)
        command=([os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['bash','--posix'])
        result=subprocess.run(command+['-c','. "$NICX_LIB/agent.sh"; init_state; device_id=11111111-1111-4111-8111-111111111111; '+script],env=self.fixture.env,text=True,capture_output=True,timeout=20)
        self.assertEqual(result.returncode,-signal.SIGKILL,result.stderr)

    def wait_until(self,predicate,timeout=15):
        deadline=time.monotonic()+timeout
        while time.monotonic()<deadline:
            result=predicate()
            if result:return result
            time.sleep(.05)
        trace=self.state/'fixture-main.trace'
        self.fail('fixture condition did not become true; fixture trace: '+(trace.read_text()[-5000:] if trace.exists() else 'none'))

    def test_session_epoch_reports_unknown_restart_gap_without_counting_it(self):
        first=self.shell('v2_session_begin;cat "$STATE/session-epoch"').strip()
        self.assertFalse((self.state/'session-gap').exists())
        second=self.shell('v2_session_begin;cat "$STATE/session-epoch"').strip()
        self.assertNotEqual(first,second)
        detail=json.loads(self.shell("printf 'agent_health 120000 8 4096 k\\n' >> \"$STATE/limits\";v2_capture_slow agent_health || exit 1;cat \"$STATE/v2-health.json\""))
        self.assertEqual(detail['session_epoch'],second)
        self.assertTrue(detail['session_gap_uncertain'])
        self.assertEqual(detail['skipped_slots'],0)
        self.assertEqual(detail['local_loss_count'],0)
        self.shell('boot_id=33333333-3333-4333-8333-333333333333;v2_init || exit 1')
        self.assertFalse((self.state/'session-gap').exists())
        self.assertFalse((self.state/'session-epoch').exists())

    def runtime_fixture(self,logs=False):
        # Real v2_main, scheduler, spool, gzip, registration, transport
        # handling and ACK; replace only data sources and HTTPS server.
        root=self.state
        config=root/'config';config.mkdir(exist_ok=True)
        token=config/'token';token.write_text('nxd_'+'a'*64+'\nhttps://beta.router.nicx.me\n11111111-1111-4111-8111-111111111111\n')
        token.chmod(0o600)
        self.fixture.write_tool('uci',r"""#!/bin/sh
# All operations below affect only this fixture's staged UCI directory.
[ "$*" != "-q changes nicx-telemetry" ] || exit 0
if [ "$1" = -t ];then
    case "$3" in set|commit)exit 0;;*)exit 1;;esac
fi
case "$*" in
 *nicx-telemetry.main.protocol_version) echo 2;;
 *nicx-telemetry.main.enabled) echo 1;;
 *nicx-telemetry.main.endpoint) echo https://beta.router.nicx.me;;
 *nicx-telemetry.main.device_id) echo 11111111-1111-4111-8111-111111111111;;
 *nicx-telemetry.main.logs_enabled) [ -e "$NICX_STATE/fixture-logs-on" ] && echo 1 || echo 0;;
 *nicx-telemetry.main.diagnostics_enabled|*nicx-telemetry.main.v2_remote_diagnostics) echo 0;;
 *nicx-telemetry.main.v2_traffic_enabled) echo 1;;
 *nicx-telemetry.main.v2_cpu_enabled) [ -e "$NICX_STATE/fixture-cpu-enabled" ] && echo 1 || echo 0;;
 *nicx-telemetry.main.v2_wifi_enabled) [ -e "$NICX_STATE/fixture-wifi-enabled" ] && echo 1 || echo 0;;
 *nicx-telemetry.main.v2_*_enabled) echo 0;;
 *nicx-telemetry.main.buffer_kb) echo 1024;;
 *)exit 1;;
esac
""")
        # Do not allow RPC tests to call a real service manager.
        self.fixture.env['NICX_SERVICE_SCRIPT']=str(self.fixture.bin/'fixture-service')
        self.fixture.write_tool('fixture-service',"""#!/bin/sh
[ "$1" = start ] || exit 1
printf 'start\n' >> "$NICX_STATE/fixture-service-calls"
""")
        if logs:(root/'fixture-logs-on').touch()
        self.fixture.write_tool('logread',"""#!/usr/bin/env python3
import os,time
from pathlib import Path
root=Path(os.environ['NICX_STATE'])
(root/'fixture-logread-pid').write_text(str(os.getpid()))
print('Wed Nov 25 10:00:00 2026 daemon.err kernel: fixture log',flush=True)
while True:time.sleep(.1)
""")
        self.fixture.write_tool('curl',r"""#!/usr/bin/env python3
import gzip,hashlib,json,os,sys
from pathlib import Path
root=Path(os.environ['NICX_STATE'])
args=sys.argv[1:];path=args[-1].rsplit('/',1)[-1]
output=Path(args[args.index('--output')+1])
raw=Path(args[args.index('--data-binary')+1][1:]).read_bytes()
if raw.startswith(b'\x1f\x8b'):raw=gzip.decompress(raw)
body=json.loads(raw)
def trace(outcome):
    event={'path':path,'clock':int((root/'fixture-clock').read_text()),'outcome':outcome,
           'batch_id':body.get('batch_id'),'challenge':body.get('challenge'),
           'producer_id':body.get('producer_id'),'sha256':hashlib.sha256(raw).hexdigest(),
           'items':[[i['stream'],i['seq']] for i in body.get('items',[])]}
    with (root/'fixture-requests.jsonl').open('a') as f:f.write(json.dumps(event)+'\n')
def respond(data,code=200):
    output.write_text(json.dumps(data));trace(code);print(code,end='')
def lost():
    trace('lost');sys.exit(7)
def flag(name):return (root/('fixture-'+name)).exists()
def store(file,data):
    tmp=file.with_suffix('.new');tmp.write_text(json.dumps(data));tmp.replace(file)
def load(file,default):
    return json.loads(file.read_text()) if file.exists() else default
registration=root/'fixture-registration.json'
reg=load(registration,{'issued':0,'confirmed':0,'challenge':None})
ledger=root/'fixture-server.json'
state=load(ledger,{'receipts':{},'items':{},'attempts':[],'bytes':0,'tx_bytes':0,'fences':[]})
state.setdefault('fences',[])
state.setdefault('tx_bytes',0)
if flag('credentials-rejected'):
    respond({'error':'invalid_credential'},401);sys.exit(0)
if path=='credential-check':
    respond({'ok':True,'protocol_version':2})
elif path=='registration-challenge':
    if flag('registration-quota'):
        respond({'error':'registration_daily_quota'},429);sys.exit(0)
    reg['issued']+=1
    reg['challenge']='aaaaaaaa-aaaa-4aaa-8aaa-'+format(reg['issued'],'012x')
    store(registration,reg);respond({'challenge':reg['challenge']})
elif path=='register':
    if body.get('challenge')!=reg['challenge'] or reg['challenge'] is None:
        respond({'error':'invalid_challenge'},400);sys.exit(0)
    reg['confirmed']+=1;reg['challenge']=None;store(registration,reg)
    if flag('register-lost-once'):
        (root/'fixture-register-lost-once').unlink();lost()
    respond({'schema_version':2,'active':True,'producer_key':'1'})
elif path=='telemetry':
    bid=body['batch_id']
    if flag('telemetry-rate-limit'):
        respond({'error':'rate_limited'},429);sys.exit(0)
    if bid in state['fences']:
        respond({'error':'batch_abandoned'},400);sys.exit(0)
    if any(i['stream']=='cpu' and i.get('values',{}).get('cpu_pct',0)>100 for i in body['items']):
        respond({'error':'validation_failed'},400);sys.exit(0)
    state['attempts'].append(bid)
    if bid not in state['receipts']:
        receipt={'schema_version':2,'device_id':body['device_id'],'batch_id':bid,'items':[]}
        for item in body['items']:
            key=body['producer_id']+':'+item['stream']+':'+str(item['seq'])
            duplicate=key in state['items']
            if not duplicate and flag('capacity-reject') and item['stream']!='traffic':
                receipt['items'].append({'stream':item['stream'],'seq':item['seq'],'status':'rejected','reason':'capacity_priority'})
                continue
            if not duplicate:
                state['items'][key]=item
                if item['stream']=='traffic':
                    state['bytes']+=int(item['values']['rx_bytes_delta'])
                    state['tx_bytes']+=int(item['values']['tx_bytes_delta'])
            receipt['items'].append({'stream':item['stream'],'seq':item['seq'],'status':'duplicate' if duplicate else 'stored'})
        state['receipts'][bid]=receipt
    store(ledger,state)
    if flag('lose-reply'):lost()
    if flag('wrong-ack-once'):
        (root/'fixture-wrong-ack-once').unlink()
        respond({**state['receipts'][bid],'batch_id':body['boot_id']})
    else:respond(state['receipts'][bid])
elif path=='recover-batch':
    bid=body['batch_id']
    if flag('wrong-fence'):
        respond({'schema_version':2,'device_id':body['device_id'],'batch_id':body['boot_id'],'abandoned':True})
    elif bid in state['receipts']:
        respond(state['receipts'][bid])
    else:
        if bid not in state['fences']:state['fences'].append(bid)
        store(ledger,state)
        respond({'schema_version':2,'device_id':body['device_id'],'batch_id':bid,'abandoned':True})
else:respond({'error':'unexpected_fixture_call'},400)
""")
        (root/'fixture-clock').write_text('120000\n')
        command=([os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['bash','--posix'])
        body=r"""
. "$NICX_LIB/agent-v2.sh"
v2_now(){
    read -r now_ms < "$root/fixture-clock";uptime=$((now_ms/1000))
    # A deliberately tiny synthetic spool exercises the real eviction and
    # pinned-record paths without stressing machine resources.
    if [ -e "$root/fixture-small-spool" ] && [ "${spool_ceiling:-0}" -gt 16384 ];then
      spool_ceiling=16384;queue_limit=16384
    fi
}
# Standalone BusyBox ash may prefer its own logread applet over PATH.
v2_reader_logread(){ exec "$root/bin/logread" -f; }
v2_structural_scan(){ return 0; }
# Keep the fault matrix on an exact two-stream workload; structural
# publication has dedicated native receipt/restart tests.
if [ -e "$NICX_STATE/fixture-fast-ticks" ];then v2_structural_finish(){ return 0; };fi
# The synthetic clock controls retry deadlines, independent of wall time.
sleep(){
    if [ "$1" = 1 ] && [ -e "$root/fixture-fast-ticks" ];then
        # The pinned main loop sleeps only after processing child completion,
        # sealing, launching sends and publishing status. Expose a completed
        # idle tick for the test that needs a deterministic clock barrier.
        if [ -e "$root/fixture-observe-idle" ] && [ -z "${send_pid:-}" ];then
            fixture_idle_tick=$((${fixture_idle_tick:-0}+1))
            printf '%s %s\n' "$now_ms" "$fixture_idle_tick" > "$root/fixture-idle-tick.new" &&
                mv "$root/fixture-idle-tick.new" "$root/fixture-idle-tick" || exit 1
        fi
        command sleep 0.08
    else command sleep "$@";fi
}
v2_capture(){
    v2_now
    case "$1" in
      traffic)
        local begin=$((now_ms-10000)) prior
        if [ -e "$root/fixture-fast-ticks" ];then
          # Synthetic monotonic counter source supplies nonoverlapping
          # intervals even when the test advances by nonuniform amounts.
          if [ -r "$root/fixture-traffic-last" ];then
            read -r prior < "$root/fixture-traffic-last" || return 1
            [ "$now_ms" -gt "$prior" ] || return 0
            begin=$prior
          fi
          printf '%s\n' "$now_ms" > "$root/fixture-traffic-last" || return 1
        fi
        v2_emit traffic "$now_ms" "$begin" valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"7"}';;
      cpu)
        local cpu=10
        if [ -e "$root/fixture-poison-once" ];then cpu=999;rm -f "$root/fixture-poison-once";fi
        v2_emit cpu "$now_ms" "$((now_ms-10000))" valid ",\"values\":{\"cpu_pct\":$cpu,\"load1\":1}";;
      *)return 1;;
    esac
}
# Preserve the real slow scheduler and publication path. Only the physical
# Wi-Fi source is replaced by a synthetic observation.
collect_wifi(){
    : > "$root/fixture-slow-entered"
    while [ -e "$root/fixture-slow-block" ];do command sleep 0.05;done
    if [ -e "$root/fixture-slow-fail-once" ];then rm -f "$root/fixture-slow-fail-once";return 1;fi
    v2_now
    printf '{"wifi":{"available":true,"radios":[]},"wifi_uptime_s":%s}\n' "$uptime" > "$STATE/wifi.json"
}
v2_main
"""
        def start():
            trace=(root/'fixture-main.trace').open('ab')
            proc=subprocess.Popen(command+['-c',body],env=self.fixture.env,
                stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=trace,start_new_session=True)
            trace.close()
            def cleanup():
                if proc.poll() is None:
                    proc.terminate()
                    try:proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:proc.kill();proc.wait(timeout=5)
                # Only this newly-created synthetic process group.
                try:os.killpg(proc.pid,signal.SIGKILL)
                except ProcessLookupError:pass
            self.addCleanup(cleanup)
            return proc
        return start,root/'v2'

    def fault_runtime(self,seed):
        start,state=self.runtime_fixture()
        (self.state/'fixture-fast-ticks').touch()
        root=self.state
        def retain_failure():
            result=getattr(self._outcome,'result',None)
            if result is None or not any(test is self for test,_ in result.failures+result.errors):return
            out=Path(tempfile.mkdtemp(prefix='nicx-v2-fault-'))
            (out/'reproduce.txt').write_text(
                f'seed={seed}\n{self.id()}\n'
                f'PYTHONPATH=tests/router python3 -m unittest -v test_v2_agent.V2Agent.{self._testMethodName}\n')
            # Synthetic test data only; no credential or auth-config copies.
            for src in (root/'fixture-requests.jsonl',root/'fixture-main.trace',root/'fixture-clock',root/'fixture-server.json',root/'status.json',state/'coverage.tsv',state/'pending'):
                if src.is_file():(out/src.name).write_bytes(src.read_bytes())
            print('Synthetic fault failure evidence:',out)
        self.addCleanup(retain_failure)
        return start,state

    def fault_clock(self,ms):
        temp=self.state/'fixture-clock.new'
        temp.write_text(str(ms)+'\n');temp.replace(self.state/'fixture-clock')

    def fault_requests(self):
        p=self.state/'fixture-requests.jsonl'
        if not p.exists():return []
        return [json.loads(line) for line in p.read_text().splitlines() if line.strip()]

    def fault_event(self,path,outcome,after=0):
        def ready():
            for event in self.fault_requests()[after:]:
                if event['path']==path and event['outcome']==outcome:return event
            return None
        event=self.wait_until(ready)
        # Let the real supervisor consume the completed child response at
        # the same synthetic time before advancing.
        time.sleep(.35)
        return event

    def fault_step(self,ms,path,outcome):
        before=len(self.fault_requests());self.fault_clock(ms)
        return self.fault_event(path,outcome,before)

    def fault_ledger(self):
        return json.loads((self.state/'fixture-server.json').read_text())

    def assert_fault_conservation(self):
        ledger=self.fault_ledger()
        expected=sum(int(i['values']['rx_bytes_delta']) for i in ledger['items'].values() if i['stream']=='traffic')
        self.assertEqual(ledger['bytes'],expected)
        self.assertEqual(ledger['tx_bytes'],sum(int(i['values']['tx_bytes_delta']) for i in ledger['items'].values() if i['stream']=='traffic'))
        self.assertFalse(set(ledger['receipts']) & set(ledger['fences']))
        intervals=sorted((i['interval_start_ms'],i['source_ms']) for i in ledger['items'].values() if i['stream']=='traffic')
        self.assertTrue(all(start<end for start,end in intervals))
        self.assertTrue(all(left[1]<=right[0] for left,right in zip(intervals,intervals[1:])))
        return ledger

    def test_real_main_loop_registration_quota_and_credential_reload(self):
        start,state=self.fault_runtime('registration-quota-reload-01')
        quota=self.state/'fixture-registration-quota';quota.touch()
        proc=start()
        self.fault_event('registration-challenge',429)
        original=(state/'pending').read_bytes()
        self.assertFalse((state/'registered').exists())
        n=len(self.fault_requests());self.fault_clock(130000)
        self.wait_until(lambda:json.loads((self.state/'status.json').read_text())['last_error']=='registration_daily_quota')
        self.assertEqual(len(self.fault_requests()),n)
        self.assertEqual((state/'pending').read_bytes(),original)
        quota.unlink()
        self.fault_step(220000,'telemetry',200)
        self.wait_until(lambda:not (state/'pending').exists())
        self.fault_step(230000,'telemetry',200)
        self.wait_until(lambda:not (state/'pending').exists())
        self.assertGreater(self.assert_fault_conservation()['bytes'],0)
        # The transport is a mock; a revoked-credential response must pause
        # the sender until a real main-loop restart, without mutating pending.
        reject=self.state/'fixture-credentials-rejected';reject.touch()
        rejected=self.fault_step(300000,'telemetry',401)
        pending=(state/'pending').read_bytes()
        self.assertEqual(hashlib.sha256(pending).hexdigest(),rejected['sha256'])
        producer=(state/'producer').read_text()
        n=len(self.fault_requests());self.fault_clock(400000)
        self.wait_until(lambda:json.loads((self.state/'status.json').read_text())['last_error']=='credentials_rejected')
        self.assertEqual(len(self.fault_requests()),n)
        self.assertEqual((state/'pending').read_bytes(),pending)
        proc.terminate();self.assertEqual(proc.wait(timeout=12),0)
        self.assert_reader_lock_released()
        reject.unlink()
        # Exercise the actual V2 RPC binding transaction against the mock
        # credential-check and local staged UCI/service fixtures.
        replacement='nxd_'+('b'*64)
        rotated=self.fixture.rpc('set_token',{'token':replacement})
        self.assertTrue(rotated['ok'],rotated)
        self.assertTrue(rotated['restarted'])
        self.assertEqual((self.state/'config/token').read_text().splitlines()[0],replacement)
        self.assertEqual((self.state/'fixture-service-calls').read_text().splitlines(),['start'])
        self.assertEqual((state/'pending').read_bytes(),pending)
        # A successful registration with a lost response must require a
        # fresh challenge, not reuse its consumed challenge.
        (self.state/'fixture-register-lost-once').touch()
        before=len(self.fault_requests())
        resumed=start()
        lost=self.fault_event('register','lost',before)
        self.assertEqual((state/'pending').read_bytes(),pending)
        self.assertFalse((state/'registered').exists())
        self.fault_step(410000,'telemetry',200)
        self.wait_until(lambda:not (state/'pending').exists())
        events=self.fault_requests()[before:]
        confirm=[e for e in events if e['path']=='register' and e['outcome']==200]
        self.assertEqual(len(confirm),1)
        self.assertNotEqual(lost['challenge'],confirm[0]['challenge'])
        accepted=next(e for e in events if e['path']=='telemetry' and e['outcome']==200)
        self.assertEqual(accepted['sha256'],rejected['sha256'])
        self.assertEqual((state/'producer').read_text(),producer)
        self.assertIn(rejected['batch_id'],self.assert_fault_conservation()['receipts'])
        resumed.terminate();self.assertEqual(resumed.wait(timeout=12),0)
        self.assert_reader_lock_released()

    def test_real_main_loop_poison_wrong_fence_and_quota_receipt_replay(self):
        start,state=self.fault_runtime('poison-fence-capacity-02')
        (self.state/'fixture-cpu-enabled').touch()
        (self.state/'fixture-poison-once').touch()
        wrong=self.state/'fixture-wrong-fence';wrong.touch()
        proc=start();self.fault_event('telemetry',200)
        self.wait_until(lambda:not (state/'pending').exists())
        poison=self.fault_step(180000,'telemetry',400)
        self.assertEqual({x[0] for x in poison['items']},{'traffic','cpu'})
        original=(state/'pending').read_bytes()
        self.fault_step(190000,'recover-batch',200)
        self.assertEqual((state/'pending').read_bytes(),original)
        self.assertFalse((state/'isolation-limit').exists())
        self.assertNotIn(poison['batch_id'],self.fault_ledger()['fences'])
        wrong.unlink()
        self.fault_step(204000,'recover-batch',200)
        self.wait_until(lambda:not (state/'pending').exists() and (state/'isolation-limit').exists())
        self.assertEqual((state/'isolation-limit').read_text().strip(),'1')
        good=self.fault_step(211000,'telemetry',200)
        self.wait_until(lambda:not (state/'pending').exists())
        self.assertEqual(good['items'],[next(x for x in poison['items'] if x[0]=='traffic')])
        singleton=self.fault_step(218000,'telemetry',400)
        self.assertEqual(singleton['items'],[next(x for x in poison['items'] if x[0]=='cpu')])
        self.fault_step(226000,'recover-batch',200)
        self.wait_until(lambda:not (state/'pending').exists() and (state/'quarantine-last').exists())
        self.assertIn(singleton['batch_id'],(state/'quarantine-last').read_text())
        ledger=self.assert_fault_conservation()
        self.assertEqual(ledger['bytes'],5)
        self.assertEqual(set(ledger['fences']),{poison['batch_id'],singleton['batch_id']})
        # A legitimate capacity rejection is not a poison fence. Replay
        # the exact accepted/rejected receipt after an ambiguous lost reply.
        (self.state/'fixture-capacity-reject').touch()
        lose=self.state/'fixture-lose-reply';lose.touch()
        partial=self.fault_step(240000,'telemetry','lost')
        pending=(state/'pending').read_bytes()
        stored=self.fault_ledger()['receipts'][partial['batch_id']]['items']
        rejected=[i for i in stored if i['status']=='rejected']
        self.assertTrue(rejected)
        self.assertTrue(all(i['stream']!='traffic' and i['reason']=='capacity_priority' for i in rejected))
        before=self.assert_fault_conservation()['bytes']
        lose.unlink()
        retry=self.fault_step(250000,'telemetry',200)
        self.wait_until(lambda:not (state/'pending').exists())
        self.assertEqual(retry['sha256'],hashlib.sha256(pending).hexdigest())
        self.assertEqual(self.assert_fault_conservation()['bytes'],before)
        self.fault_clock(260000)
        self.wait_until(lambda:json.loads((self.state/'status.json').read_text())['server_rejected_count']==len(rejected))
        self.assertGreaterEqual(json.loads((self.state/'status.json').read_text())['dropped_samples'],1)
        proc.terminate();self.assertEqual(proc.wait(timeout=12),0)
        self.assert_reader_lock_released()

    def test_real_main_loop_rate_limit_pinned_queue_and_slow_recovery(self):
        start,state=self.fault_runtime('rate-limit-small-spool-slow-03')
        (self.state/'fixture-observe-idle').touch()
        (self.state/'fixture-wifi-enabled').touch()
        small=self.state/'fixture-small-spool';small.touch()
        block=self.state/'fixture-slow-block';block.touch()
        proc=start();self.fault_event('telemetry',200)
        self.wait_until(lambda:not (state/'pending').exists() and (state/'slow-attempt').exists() and (self.state/'fixture-slow-entered').exists())
        rate=self.state/'fixture-telemetry-rate-limit';rate.touch()
        limited=self.fault_step(180000,'telemetry',429)
        pending=(state/'pending').read_bytes()
        selected=(state/'selected').read_text().splitlines()
        self.assertTrue(selected)
        self.assertEqual(hashlib.sha256(pending).hexdigest(),limited['sha256'])
        n=len(self.fault_requests())
        # Advance several ordinary scheduled samples before the earliest
        # possible retry. Actual queue limits and immutable pins still apply.
        for clock in (190000,200000,210000,220000,230000):
            self.fault_clock(clock)
            time.sleep(.4)
        self.wait_until(lambda:json.loads((self.state/'status.json').read_text())['dropped_samples']>0)
        status=json.loads((self.state/'status.json').read_text())
        self.assertEqual(status['last_error'],'rate_limited')
        self.assertEqual(len(self.fault_requests()),n)
        self.assertLessEqual(status['queue_bytes'],status['queue_limit_bytes'])
        self.assertTrue(all((state/'spool'/name).is_file() for name in selected))
        self.assertEqual((state/'pending').read_bytes(),pending)
        proc.terminate();self.assertEqual(proc.wait(timeout=12),0)
        self.assert_reader_lock_released()
        self.assertTrue((state/'slow-attempt').exists())
        rate.unlink();small.unlink();block.unlink()
        (self.state/'fixture-slow-fail-once').touch()
        before=len(self.fault_requests());resumed=start()
        accepted=self.fault_event('telemetry',200,before)
        # The receipt removes pending before the supervisor publishes its
        # acknowledgment timestamp and next-send deadline. Keep the clock
        # at the recovery time until that entire transition is observable.
        # Otherwise a busy runner may consume the receipt at 360000 and
        # schedule the next send beyond the test's frozen clock.
        ack = state/'last_ack'
        self.wait_until(lambda:not (state/'pending').exists() and
                        ack.is_file() and ack.read_text().strip()=='230000')
        self.assertEqual(accepted['sha256'],limited['sha256'])
        self.assertTrue((state/'slow-uncertain').exists())
        self.assertIn('wifi',(state/'slow-uncertain').read_text())
        self.assertTrue((state/'session-gap').exists())
        self.wait_until(lambda:any(json.loads(p.read_text()).get('detail',{}).get('collection_failure') for p in (state/'spool').glob('*.wifi.*')))
        self.fault_clock(270000)
        self.wait_until(lambda:any(json.loads(p.read_text()).get('detail',{}).get('wifi',{}).get('available') for p in (state/'spool').glob('*.wifi.*')))
        # A newly published slow sample is not an idle supervisor. A
        # request at 270000 can still be in flight; advancing the clock
        # during its ACK would move next_send beyond the frozen 360000.
        # Require a NEW idle tick at the current time after observation,
        # not a fixed wall-clock sleep or a stale idle marker.
        idle = self.state/'fixture-idle-tick'
        def idle_tick():
            try:
                stamp, sequence = map(int, idle.read_text().split())
                return sequence if stamp == 270000 else -1
            except FileNotFoundError:
                return -1
        previous_idle = idle_tick()
        self.wait_until(lambda:idle_tick()>previous_idle)
        self.fault_step(360000,'telemetry',200)
        self.wait_until(lambda:not (state/'pending').exists())
        ledger=self.assert_fault_conservation()
        wifi=[i for i in ledger['items'].values() if i['stream']=='wifi']
        self.assertTrue(any(i['status']=='unavailable' and i['detail'].get('collection_failure') for i in wifi))
        self.assertTrue(any(i['status']=='partial' and i['detail'].get('wifi',{}).get('available') for i in wifi))
        resumed.terminate();self.assertEqual(resumed.wait(timeout=12),0)
        self.assert_reader_lock_released()

    def test_real_main_loop_429_retry_then_mismatched_receipt(self):
        start,state=self.fault_runtime('rate-limit-wrong-receipt-04')
        proc=start();self.fault_event('telemetry',200)
        self.wait_until(lambda:not (state/'pending').exists())
        rate=self.state/'fixture-telemetry-rate-limit';rate.touch()
        limited=self.fault_step(180000,'telemetry',429)
        original=(state/'pending').read_bytes()
        n=len(self.fault_requests())
        self.fault_clock(239000)
        self.wait_until(lambda:json.loads((self.state/'status.json').read_text())['last_error']=='rate_limited')
        self.assertEqual(len(self.fault_requests()),n)
        self.assertEqual((state/'pending').read_bytes(),original)
        rate.unlink()
        (self.state/'fixture-wrong-ack-once').touch()
        wrong=self.fault_step(260000,'telemetry',200)
        self.assertEqual(wrong['sha256'],limited['sha256'])
        self.assertEqual((state/'pending').read_bytes(),original)
        accepted=self.assert_fault_conservation()['bytes']
        n=len(self.fault_requests())
        self.fault_clock(379000)
        self.wait_until(lambda:json.loads((self.state/'status.json').read_text())['last_error']=='invalid_acknowledgment')
        self.assertEqual(len(self.fault_requests()),n)
        self.assertEqual((state/'pending').read_bytes(),original)
        # A failed retry after a 429 retains the doubled 120s backoff,
        # plus at most 30s jitter.
        retry=self.fault_step(420000,'telemetry',200)
        self.wait_until(lambda:not (state/'pending').exists())
        self.assertEqual(retry['sha256'],wrong['sha256'])
        self.assertEqual(self.assert_fault_conservation()['bytes'],accepted)
        proc.terminate();self.assertEqual(proc.wait(timeout=12),0)
        self.assert_reader_lock_released()

    def test_real_main_loop_lost_receipt_restart_replays_without_duplicate_bytes(self):
        start,state=self.runtime_fixture()
        proc=start()
        ledger=self.state/'fixture-server.json'
        self.wait_until(lambda:ledger.exists() and not (state/'pending').exists())
        (self.state/'fixture-lose-reply').touch()
        (self.state/'fixture-clock.new').write_text('180000\n')
        (self.state/'fixture-clock.new').replace(self.state/'fixture-clock')
        self.wait_until(lambda:ledger.exists() and json.loads(ledger.read_text())['bytes']==5 and (state/'pending').exists())
        initial=json.loads(ledger.read_text())
        pending=(state/'pending').read_bytes()
        producer=(state/'producer').read_text()
        self.assertEqual(initial['bytes'],5)
        proc.terminate();self.assertEqual(proc.wait(timeout=8),0)
        self.assertEqual((state/'pending').read_bytes(),pending)
        (self.state/'fixture-lose-reply').unlink()
        resumed=start()
        self.wait_until(lambda:ledger.exists() and len(json.loads(ledger.read_text())['attempts'])>len(initial['attempts']) and not (state/'pending').exists())
        result=json.loads(ledger.read_text())
        self.assertEqual(result['attempts'][-2:],[initial['attempts'][-1]]*2)
        self.assertEqual(result['bytes'],5)
        self.assertEqual((state/'producer').read_text(),producer)
        self.assertTrue((state/'session-gap').exists())
        resumed.terminate();self.assertEqual(resumed.wait(timeout=8),0)

    def test_real_reader_releases_inherited_lock_after_main_sigkill(self):
        start,state=self.runtime_fixture(logs=True)
        proc=start()
        self.wait_until(lambda:(self.state/'fixture-logread-pid').exists() and (state/'log-dropped').exists(),timeout=12)
        old_epoch=(state/'log-reader-epoch').read_text()
        old_pid=int((self.state/'fixture-logread-pid').read_text())
        proc.kill();self.assertEqual(proc.wait(timeout=5),-signal.SIGKILL)
        def released():
            with (self.state/'agent.lock').open('a') as lock:
                try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError:return False
                return True
        self.wait_until(released,timeout=12)
        old_stat=Path(f'/proc/{old_pid}/stat')
        if old_stat.exists():self.assertIn(old_stat.read_text().rsplit(') ',1)[1][0],('Z','X'))
        resumed=start()
        self.wait_until(lambda:(state/'log-reader-epoch').exists() and (state/'log-reader-epoch').read_text()!=old_epoch)
        self.assertTrue((state/'log-backlog-uncertain').exists())
        self.assertTrue((state/'session-gap').exists())
        resumed.terminate();self.assertEqual(resumed.wait(timeout=8),0)
        self.wait_until(released,timeout=8)

    def assert_reader_lock_released(self):
        def released():
            with (self.state/'agent.lock').open('a') as lock:
                try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError:return False
                return True
        self.wait_until(released,timeout=12)

    def test_supervisor_sigkill_cleans_orphaned_reader_processes(self):
        start,state=self.runtime_fixture(logs=True)
        proc=start()
        self.wait_until(lambda:(state/'reader-supervisor').exists() and (state/'reader-awk').exists() and (self.state/'fixture-logread-pid').exists())
        identities=[tuple(map(int,(state/f'reader-{name}').read_text().split())) for name in ('awk','logread','supervisor')]
        os.kill(identities[-1][0],signal.SIGKILL)
        self.assertEqual(proc.wait(timeout=12),1)
        self.assert_reader_lock_released()
        self.assertTrue((state/'log-backlog-uncertain').exists())
        for pid,ticks in identities:
            stat=Path(f'/proc/{pid}/stat')
            try:fields=stat.read_text().rsplit(') ',1)[1].split()
            except FileNotFoundError:continue
            self.assertTrue(fields[0] in ('Z','X') or int(fields[19])!=ticks)
        resumed=start()
        self.wait_until(lambda:(state/'reader-supervisor').exists())
        resumed.terminate();self.assertEqual(resumed.wait(timeout=8),0)
        self.assert_reader_lock_released()

    def test_abnormal_logread_exit_releases_lock_and_marks_unknown_occurrences(self):
        start,state=self.runtime_fixture(logs=True)
        proc=start()
        self.wait_until(lambda:(self.state/'fixture-logread-pid').exists() and (state/'log-dropped').exists(),timeout=12)
        os.kill(int((self.state/'fixture-logread-pid').read_text()),signal.SIGKILL)
        self.assertEqual(proc.wait(timeout=15),1)
        self.assert_reader_lock_released()
        self.assertTrue((state/'log-backlog-uncertain').exists())

    def test_reader_counter_publication_failure_is_not_reported_as_zero(self):
        start,state=self.runtime_fixture(logs=True)
        self.fixture.write_tool('mv',"""#!/bin/sh
case "$1" in */log-dropped.new)exit 1;;esac
exec /bin/mv "$@"
""")
        proc=start()
        self.wait_until(lambda:(self.state/'fixture-logread-pid').exists())
        self.assertEqual(proc.wait(timeout=18),1)
        self.assert_reader_lock_released()
        self.assertTrue((state/'log-backlog-uncertain').exists())
        self.assertFalse((state/'log-dropped').exists())

    def test_running_main_saved_optout_stops_reader_without_restart(self):
        start,state=self.runtime_fixture(logs=True)
        proc=start()
        self.wait_until(lambda:(state/'log-dropped').exists() and (self.state/'fixture-server.json').exists(),timeout=12)
        (self.state/'fixture-logs-on').unlink()
        (self.state/'fixture-clock.new').write_text('180000\n')
        (self.state/'fixture-clock.new').replace(self.state/'fixture-clock')
        # Reader shutdown and the uncertainty marker precede journaled
        # privacy cleanup. Wait for the full transition, not its midpoint.
        def private_logs_purged():
            return ((state/'log-backlog-uncertain').exists()
                    and not (state/'reader-supervisor').exists()
                    and not (state/'logpipe').exists()
                    and not (state/'privacy-plan').exists()
                    and not (state/'privacy-journal').exists()
                    and not (state/'log-import.ready').exists()
                    and not (state/'logs'/'current.tmp').exists()
                    and not list((state/'spool').glob('*.logs.*'))
                    and not list((state/'spool').glob('*.critical.*'))
                    and not list((state/'logs').glob('*.ready')))
        self.wait_until(private_logs_purged)
        self.assertIsNone(proc.poll())
        self.assertTrue(private_logs_purged())
        # Re-enable must require a reload, not silently resume.
        (self.state/'fixture-logs-on').touch()
        (self.state/'fixture-clock.new').write_text('240000\n')
        (self.state/'fixture-clock.new').replace(self.state/'fixture-clock')
        time.sleep(1.5)
        self.assertIsNone(proc.poll())
        self.assertTrue(private_logs_purged())
        proc.terminate();self.assertEqual(proc.wait(timeout=8),0)
        self.assert_reader_lock_released()

    def test_ack_sort_failure_retains_pending_and_original_observations(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"7"}' || exit 1
now_ms=60000;v2_seal || exit 2
""")
        batch=json.loads((self.state/'pending').read_text())
        response={'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],
                  'items':[{'stream':i['stream'],'seq':i['seq'],'status':'stored'} for i in batch['items']]}
        (self.state/'response').write_text(json.dumps(response))
        original=(self.state/'pending').read_bytes()
        self.shell('sort(){ return 1; };v2_ack && exit 3; test -s "$STATE/pending"')
        self.assertEqual((self.state/'pending').read_bytes(),original)
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        self.shell('v2_ack || exit 4')
        self.assertFalse((self.state/'pending').exists())

    def test_rejected_ack_failed_projection_keeps_pending_until_retry(self):
        self.shell("""v2_emit traffic 10000 0 valid ',\"values\":{\"rx_bytes_delta\":\"5\",\"tx_bytes_delta\":\"7\"}' || exit 1
now_ms=60000;v2_seal || exit 2""")
        batch=json.loads((self.state/'pending').read_text())
        response={'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],
                  'items':[{'stream':i['stream'],'seq':i['seq'],'status':'rejected','reason':'traffic_overlap'} for i in batch['items']]}
        (self.state/'response').write_text(json.dumps(response))
        original=(self.state/'pending').read_bytes()
        self.shell(r"""awk(){ case "$1" in *'split($1,f,".")'*)return 1;;esac;command awk "$@"; }
v2_ack && exit 3
test -s "$STATE/pending" """)
        self.assertEqual((self.state/'pending').read_bytes(),original)
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['server_rejected_count'],1)
        self.assertFalse((self.state/'pending').exists())

    def test_count_scheduler_matches_fractional_slots_and_independent_phase(self):
        result=self.shell(r'''
for t in 0 8570 8571 17142 59999 60000 68571;do v2_slot 60000 10000 7 "$t";echo "$slot";done
for t in 0 60000 68000 120000;do v2_slot 60000 17000 0 "$t";echo "$slot";done
''')
        self.assertEqual(result.splitlines(),['0','0','8571','17142','51428','60000','68571','0','51000','68000','119000'])

    def test_interrupted_slow_attempt_is_sticky_uncertainty_not_exact_loss(self):
        self.shell(r"""
v2_slow_attempt_begin wifi || exit 201
kill -KILL $$
""",crash=True)
        result=self.shell(r"""
v2_slow_uncertain_json;echo
v2_slow_attempt_begin hardware || exit 202
v2_slow_attempt_finish || exit 203
v2_slow_uncertain_json;echo
v2_total_loss
""")
        self.assertEqual(result.splitlines(),['["wifi"]','["wifi"]','0'])
        self.shell(r"""
v2_slow_attempt_begin pressure || exit 204
kill -KILL $$
""",crash=True)
        self.assertEqual(json.loads(self.shell('v2_slow_uncertain_json')),['pressure','wifi'])
        self.assertEqual(json.loads(self.shell('v2_slow_uncertain_json')),['pressure','wifi'])
        self.shell(r"""
printf 'agent_health 60000 12 4096 k\n' >> "$STATE/limits"
v2_capture_slow agent_health && v2_finish_slow agent_health || exit 205
""")
        item=json.loads(next((self.state/'spool').glob('*.agent_health.*')).read_text())
        self.assertEqual(item['detail']['uncertain_slow_streams'],['pressure','wifi'])
        self.assertEqual(item['detail']['local_loss_count'],0)
        self.shell('boot_id=33333333-3333-4333-8333-333333333333;v2_init || exit 206')
        self.assertFalse((self.state/'slow-uncertain').exists())

    def test_independent_fast_and_slow_attempts_recover_without_exact_loss(self):
        self.shell(r"""
v2_attempt_begin fast traffic || exit 200
v2_attempt_begin slow hardware || exit 201
v2_attempt_recover fast && v2_attempt_recover slow || exit 202
v2_attempt_uncertain_json fast;echo
v2_attempt_uncertain_json slow;echo
v2_attempt_begin fast cpu && v2_attempt_finish fast || exit 203
v2_attempt_uncertain_json fast;echo
v2_total_loss
""")
        self.assertEqual(json.loads(self.shell('v2_attempt_uncertain_json fast')),['traffic'])
        self.assertEqual(json.loads(self.shell('v2_attempt_uncertain_json slow')),['hardware'])
        self.assertEqual(self.shell('v2_total_loss').strip(),'0')
        self.shell(r"""
printf 'agent_health 60000 12 4096 k\n' >> "$STATE/limits"
v2_capture_slow agent_health && v2_finish_slow agent_health || exit 205
""")
        item=json.loads(next((self.state/'spool').glob('*.agent_health.*')).read_text())
        self.assertEqual(item['detail']['uncertain_fast_streams'],['traffic'])
        self.assertEqual(item['detail']['uncertain_slow_streams'],['hardware'])

    def test_saved_log_opt_out_refuses_private_batch_and_preserves_core(self):
        self.shell(r"""
logs_enabled=1
remote_v2_diagnostics=1
printf 'logs 60000 100 2048 n\ncritical 15000 16 2048 c\n' >> "$STATE/limits"
v2_emit logs 1000 null valid ',"detail":{"severity":5,"service":"test","message":"private fixture"}' || exit 200
v2_emit cpu 2000 null partial ',"values":{"cpu_pct":null,"load1":1}' || exit 201
now_ms=60000;v2_seal 1 || exit 202
v2_check_private_send telemetry || exit 203
: > "$NICX_STATE/fixture-log-consent-off"
if v2_check_private_send telemetry;then exit 204;fi
test "$(cat "$STATE/http.code")" = 0 || exit 205
v2_purge_streams logs || exit 206
test ! -e "$STATE/pending" || exit 207
v2_seal 1 && v2_check_private_send telemetry || exit 208
""")
        self.assertFalse(list((self.state/'spool').glob('*.logs.*')))
        self.assertEqual(len(list((self.state/'spool').glob('*.cpu.*'))),1)
        self.assertEqual(json.loads((self.state/'response').read_text())['error'],'local_log_consent_changed')
        self.assertEqual([i['stream'] for i in json.loads((self.state/'pending').read_text())['items']],['cpu'])

    def test_idle_revocation_stops_private_workers_and_discards_only_private_records(self):
        self.shell(r"""
logs_enabled=1;remote_v2_diagnostics=1
printf 'logs 60000 100 2048 n\ncritical 15000 16 2048 c\ndiagnostics 15000 2 16384 o\n' >> "$STATE/limits"
v2_emit logs 1000 null valid ',"detail":{"severity":5,"service":"test","message":"private fixture"}' || exit 201
v2_emit cpu 2000 null partial ',"values":{"cpu_pct":null,"load1":1}' || exit 202
now_ms=60000;v2_seal 1 || exit 203
# The in-flight sender and private collector are supervised child processes.
sleep 60 & send_pid=$!; sender=$send_pid
sleep 60 & slow_pid=$!; collector=$slow_pid
slow_stream=diagnostics
sleep 60 & log_pid=$!; reader=$log_pid
sleep 60 & logread_pid=$!
sleep 60 & tick_pid=$!
recover_requested=1;backoff=60;next_send=999999
: > "$NICX_STATE/fixture-log-consent-off"
: > "$NICX_STATE/fixture-consent-off"
: > "$STATE/diagnostic-job"
v2_refresh_private_consent || exit 204
test "$logs_enabled$remote_v2_diagnostics" = 00 || exit 205
test -z "$send_pid$slow_pid$log_pid$logread_pid$tick_pid" || exit 206
! kill -0 "$sender" 2>/dev/null && ! kill -0 "$collector" 2>/dev/null && ! kill -0 "$reader" 2>/dev/null || exit 207
test ! -e "$STATE/pending" && test ! -e "$STATE/diagnostic-job" || exit 208
test "$recover_requested" = 0 && test "$next_send" = 0 || exit 209
rm -f "$NICX_STATE/fixture-log-consent-off" "$NICX_STATE/fixture-consent-off"
v2_refresh_private_consent || exit 210
test "$logs_enabled$remote_v2_diagnostics" = 00 || exit 211
v2_seal 1 || exit 212
""")
        self.assertEqual([i['stream'] for i in json.loads((self.state/'pending').read_text())['items']],['cpu'])
        self.assertTrue((self.state/'log-backlog-uncertain').exists())

    def test_idle_opt_out_preserves_unrelated_sealed_recovery(self):
        self.shell(r"""
logs_enabled=1;remote_v2_diagnostics=1
v2_emit cpu 2000 null partial ',"values":{"cpu_pct":null,"load1":1}' || exit 220
now_ms=60000;v2_seal 1 || exit 221
cp "$STATE/pending" "$STATE/fixture-original"
recover_requested=1
: > "$NICX_STATE/fixture-log-consent-off"
v2_refresh_private_consent || exit 222
cmp "$STATE/pending" "$STATE/fixture-original" || exit 223
test "$recover_requested" = 1 || exit 224
""")

    def test_slow_status_and_failure_marker(self):
        result=self.shell(r"""
v2_slow_quality wifi '{"wifi":{"available":false,"radios":[]}}'
v2_slow_quality wifi '{"wifi":{"available":true,"radios":[]}}'
v2_slow_quality connectivity '{"connectivity":{"reason":"optional probes disabled"}}'
v2_slow_quality connectivity '{"connectivity":{"ipv4":{"available":false},"dns":{"available":true,"reachable":false}}}'
v2_slow_quality conntrack '{"firewall":{"conntrack_count":0,"conntrack_max":100}}'
v2_slow_quality conntrack '{"firewall":{"conntrack_count":null,"conntrack_max":100}}'
v2_slow_quality filesystem '{"storage":{}}'
v2_slow_quality filesystem '{"storage":{"tmp":{},"overlay":{}}}'
v2_failed_slow wifi || exit 203
v2_total_loss
""")
        self.assertEqual(result.splitlines(),['unavailable','partial','skipped','partial','valid','partial','unavailable','valid','1'])
        item=json.loads(next((self.state/'spool').glob('*')).read_text())
        self.assertEqual(item['status'],'unavailable')
        self.assertEqual(item['detail'],{'collection_failure':True})

    def test_source_quality_distinguishes_failure_and_observed_zero(self):
        result=self.shell(r'''
v2_slow_quality routing '{"routing_status":{"status":"query_failed","total_interfaces":0,"rows":[]}}'
v2_slow_quality routing '{"routing_status":{"status":"observed","total_interfaces":0,"rows":[]}}'
v2_slow_quality routing '{"routing_status":{"status":"query_failed","total_interfaces":0,"rows":[]},"link_errors":{"status":"observed","total_interfaces":0,"rows":[]}}'
v2_slow_quality services '{"services":{"dnsmasq":null,"firewall":null},"adguard_stats":{"status":"disabled"}}'
v2_slow_quality services '{"services":{"dnsmasq":false}}'
v2_slow_quality services '{"services":{},"adguard_stats":{"status":"observed","queries":0,"blocked_filtering":0}}'
du(){ return 1; }
v2_capture_slow agent_health && exit 1
test ! -e "$STATE/slow.result"
''')
        self.assertEqual(result.splitlines(),['unavailable','partial','partial','unavailable','partial','partial'])

    def test_hardware_quality_counts_observed_zero_not_empty_placeholders(self):
        result=self.shell(r"""
v2_slow_quality hardware '{"hardware":{"irq_rows":[]},"conntrack_events":null}'
v2_slow_quality hardware '{"hardware":{"irq_rows":[],"irq_cpu_count":0},"conntrack_events":{"complete":false,"counters":{}},"memory":{"accounting_kb":{},"kernel_kb":{},"zones":[],"free_blocks":[],"swap":{},"zram":[],"sockets":{"TCP":{}}},"cpu_frequency":[{"policy":"policy0"}]}'
v2_slow_quality hardware '{"hardware":{"irq_rows":[],"irq_cpu_count":4},"conntrack_events":null}'
v2_slow_quality hardware '{"hardware":{"irq_rows":[]},"conntrack_events":{"complete":true,"counters":{"drop":"0"}}}'
v2_slow_quality hardware '{"hardware":{"irq_rows":[]},"conntrack_events":null,"memory":{"accounting_kb":{"free":0}}}'
v2_slow_quality hardware '{"hardware":{"irq_rows":[]},"conntrack_events":null,"steering":{"queue_files_seen":0,"irqs":[],"queues":[]}}'
v2_slow_quality hardware '{"hardware":{"irq_rows":[]},"conntrack_events":null,"cpu_frequency":[{"policy":"policy0","scaling_cur_freq":800000}]}'
v2_slow_quality hardware '{"hardware":{"irq_rows":[]},"conntrack_events":null,"cpu_softirq":{"NET_RX":"0"}}'
""")
        self.assertEqual(result.splitlines(),['unavailable','unavailable']+['partial']*6)

    def test_pressure_quality_distinguishes_empty_reads_and_zero_gauges(self):
        result=self.shell(r"""
m='{"uptime_s":10,"window_s":null,"vm":[],"psi":[],"zram":[],"slab":{"total_kb":null,"reclaimable_kb":null,"unreclaimable_kb":null,"reclaimable_delta_kb":null,"unreclaimable_delta_kb":null},"swap":{"total_kb":null,"free_kb":null}}'
t='{"uptime_s":10,"window_s":null,"cores":[],"softirq":[],"invalid_rows":1,"omitted_rows":0}'
v2_slow_quality pressure "{\"memory_activity\":$m,\"softnet\":$t}"
m=$(printf '%s' "$m" | sed 's/"total_kb":null/"total_kb":0/')
v2_slow_quality pressure "{\"memory_activity\":$m,\"softnet\":$t}"
""")
        self.assertEqual(result.splitlines(),['unavailable','partial'])

    def test_status_allocation_failure_does_not_publish_fake_zero(self):
        self.shell(r"""
v2_status "$STATE" || exit 1
cp "$STATE/status.json" "$STATE/status.fixture"
du(){ return 1; }
v2_status "$STATE" && exit 2
cmp "$STATE/status.fixture" "$STATE/status.json"
""")

    def test_invalid_traffic_interval_does_not_publish_role_bytes(self):
        self.shell(r'''
collect_network(){
  uptime=20
  printf '%s\n' '{"interfaces":[],"rx_bytes_delta":5,"tx_bytes_delta":7,"elapsed_s":60,"uplinks":{"wan":{"ifindex":1,"rx_bytes_delta":"5","tx_bytes_delta":"7"}},"uplink_elapsed_s":60}' > "$STATE/network.json"
}
v2_capture traffic || exit 1
''')
        item=json.loads(next((self.state/'spool').glob('*')).read_text())
        self.assertEqual(item['status'],'unavailable')
        self.assertEqual(item['source_ms'],20000)
        self.assertIsNone(item['interval_start_ms'])
        self.assertEqual(item['values'],{'rx_bytes_delta':None,'tx_bytes_delta':None})
        self.assertNotIn('detail',item)

    def test_native_typed_slow_collectors_match_shared_wire_contract(self):
        self.shell(r"""
printf 'connectivity 60000 12 4096 k\nprocess_cpu 60000 8 4096 n\nconntrack 60000 12 2048 n\nfilesystem 300000 4 2048 o\nsqm 60000 12 4096 n\ncake_tins 120000 8 8192 n\nrouting 120000 8 4096 n\nservices 120000 8 4096 n\nprocess_memory 120000 4 16384 o\npressure 60000 12 8192 k\nhardware 300000 4 12288 o\nagent_health 120000 8 4096 k\n' >> "$STATE/limits"
for stream in wifi connectivity process_cpu conntrack filesystem sqm cake_tins routing services process_memory pressure hardware agent_health;do
  v2_capture_slow "$stream" && v2_finish_slow "$stream" || exit 204
done
""")
        items=[json.loads(p.read_text()) for p in (self.state/'spool').glob('*')]
        self.assertEqual({i['stream'] for i in items},{'wifi','connectivity','process_cpu','conntrack','filesystem','sqm','cake_tins','routing','services','process_memory','pressure','hardware','agent_health'})
        root=Path(__file__).resolve().parents[2]
        proc=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';"
            "for(const item of JSON.parse(readFileSync(0,'utf8'))){"
            "observationSchema.parse(item);"
            "observationSchema.parse({...item,detail:sanitizeCollectorDetail(item.stream,item.detail)});}"],
            input=json.dumps(items),text=True,capture_output=True,cwd=root,timeout=20)
        self.assertEqual(proc.returncode,0,proc.stderr)


    def test_populated_qdisc_and_cake_parsers_round_trip_exact_counters(self):
        # Exercise actual tc parsers and the agent's envelope, not hand-
        # constructed empty qdisc results. Use only synthetic interface names.
        (self.state/'tc-fixture').write_text(
            'qdisc cake 8001: dev wan root bandwidth 30Mbit diffserv4\n'
            ' Sent 18446744073709551615 bytes 0002 pkt (dropped 0000, overlimits 18446744073709551616 requeues 0)\n'
            ' backlog 0008b 0002p requeues 0\n'
            ' Bulk Best Effort Video Voice\n'
            ' pkts 0001 2 3 4\n bytes 18446744073709551615 18446744073709551616 30 40\n'
            ' drops 0 1 2 3\n marks 0 2 3 4\n av_delay 900us 2ms 3ms 4ms\n pk_delay 1ms bad 3ms 4ms\n'
            'qdisc fq_codel 8002: dev ifb4wan root\n Sent 99 bytes 1 pkt (dropped 1, overlimits 0 requeues 0)\n'
            'qdisc cake 123456789: dev malformed root\n Sent 3 bytes 3 pkt\n'
            'qdisc cake 3: dev malformed root\n Sent 18446744073709551616 bytes 1 pkt\n'
        )
        self.shell(r"""
printf 'sqm 60000 12 4096 n\ncake_tins 120000 8 8192 n\n' >> "$STATE/limits"
collect_qdiscs(){
 q=$(awk -f "$LIB/qdisc-detail.awk" "$STATE/tc-fixture") || return 1
 t=$(awk -f "$LIB/cake-tins.awk" "$STATE/tc-fixture") || return 1
 printf '{"qdiscs":%s,"qdisc_status":"observed","qdisc_uptime_s":123.45}\n' "$q" > "$STATE/qdisc.json"
 printf '{"cake_tins":%s,"cake_tins_uptime_s":123.45}\n' "$t" > "$STATE/cake-tins.json"
}
for stream in sqm cake_tins;do v2_capture_slow "$stream" && v2_finish_slow "$stream" || exit 204;done
""")
        items={i['stream']:i for i in (json.loads(p.read_text()) for p in (self.state/'spool').glob('*'))}
        q=items['sqm']['detail']['qdiscs']
        self.assertEqual(len(q),2)
        self.assertEqual((q[0]['bytes'],q[0]['packets'],q[0]['drops'],q[0]['backlog_bytes']),('18446744073709551615','2','0','8'))
        self.assertIsNone(q[0]['overlimits'])
        tins=items['cake_tins']['detail']['cake_tins']['queues'][0]['tins']
        self.assertEqual((tins[0]['packets'],tins[0]['bytes'],tins[0]['avg_delay_ms']),('1','18446744073709551615',0.9))
        self.assertIsNone(tins[1]['bytes'])
        self.assertIsNone(tins[1]['peak_delay_ms'])
        self.assert_wire_roundtrip(list(items.values()))

    def assert_wire_roundtrip(self,items):
        root=Path(__file__).resolve().parents[2]
        proc=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';"
            "for(const item of JSON.parse(readFileSync(0,'utf8'))){"
            "const parsed=observationSchema.parse(item);"
            "const cleaned=parsed.detail===undefined?parsed:{...parsed,detail:sanitizeCollectorDetail(parsed.stream,parsed.detail)};"
            "observationSchema.parse(cleaned);"
            "if(JSON.stringify(parsed)!==JSON.stringify(cleaned))throw Error('golden typed projection changed: '+item.stream);}"],
            input=json.dumps(items),text=True,capture_output=True,cwd=root,timeout=20)
        self.assertEqual(proc.returncode,0,proc.stderr)

    def test_populated_wifi_source_parser_canonicalizes_decimal_counters(self):
        # Feed the actual iw parser, then the interval parser, with two
        # captures. Raw MAC stays in local source fixture only.
        result=self.shell(r"""
printf 'Station 02:00:00:00:00:01 (on wlan0)\n signal: -42 dBm\n rx bytes: 0009007199254740993\n tx bytes: 0000\n tx retries: 18446744073709551616\n tx failed: 0001\n rx bitrate: 2402.0 MBit/s EHT-MCS 13 EHT-NSS 2 320MHz EHT-GI 2\n connected time: 00010 seconds\n' |
 awk -f "$LIB/wifi-stations.awk" > "$STATE/station.fixture" || exit 201
cat "$STATE/station.fixture"
""")
        fields=result.split()
        self.assertEqual(fields[2:6],['9007199254740993','0','-','1'])
        self.assertEqual(fields[8:10],['10','EHT/MCS13/NSS2/320MHz/GI2'])
        detail={'wifi':{'available':True,'interfaces_complete':True,'phy_detail_limit':8,'phy_detail_reported':1,
                         'radios':[{'name':'wlan0','stations_available':True,'stations':1,'signal_samples':1,'signal_avg_dbm':-42,
                         'clients':[{'client_id':'a'*32,'signal_dbm':-42,'rx_bytes':fields[2],'tx_bytes':fields[3],
                         'tx_failed':fields[5],'connected_s':fields[8],'rx_phy':fields[9],'rx_rate_mbps':float(fields[6])}],
                         'survey':{}}]},'wifi_uptime_s':123.45}
        self.assert_wire_roundtrip([{'stream':'wifi','seq':1,'policy_revision':1,'source_ms':123450,'interval_start_ms':None,'observed_at':None,'status':'partial','detail':detail}])


    def test_populated_wifi_collects_private_identity_and_interval_through_wire(self):
        config=self.state/'config';config.mkdir(exist_ok=True)
        salt=config/'privacy-salt';salt.write_text('e'*64+'\n');salt.chmod(0o600)
        iface=self.state/'sys/class/net/wlan0';iface.mkdir(parents=True)
        (iface/'ifindex').write_text('5\n')
        self.fixture.write_tool('iw',r"""#!/bin/sh
case "$*" in
 dev) printf 'phy#0\n\tInterface wlan0\n';;
 'reg get') echo 'country IN: DFS-UNSET';;
 'dev wlan0 info') echo 'channel 36 (5180 MHz), width: 80 MHz';;
 'dev wlan0 station dump') cat "$NICX_STATE/station-fixture";;
 'dev wlan0 survey dump') cat "$NICX_STATE/survey-fixture";;
 *) exit 1;;
esac
""")
        def fixture(tag,age,rx,active,busy):
            (self.state/f'station-{tag}').write_text(
                f'Station 02:00:00:00:00:01 (on wlan0)\n signal: -42 dBm\n connected time: {age} seconds\n rx bytes: {rx}\n tx bytes: 10\n'
                ' rx bitrate: 1200 MBit/s HE-MCS 11 HE-NSS 2 80MHz HE-GI 0\n')
            (self.state/f'survey-{tag}').write_text(
                f'frequency: 5180 MHz [in use]\nchannel active time: {active} ms\nchannel busy time: {busy} ms\nnoise: -95 dBm\n')
        fixture('first',100,9007199254740993,'0001000','000120')
        fixture('second',130,9007199254741000,31000,6120)
        raw=self.shell(r"""
uptime_now(){ uptime=$fixture_uptime; }
for tag in first second;do
  cp "$STATE/station-$tag" "$STATE/station-fixture"
  cp "$STATE/survey-$tag" "$STATE/survey-fixture"
  case "$tag" in first)fixture_uptime=10;;second)fixture_uptime=40;;esac
  collect_wifi "$STATE/sys" || exit 206
  cat "$STATE/wifi.json"
done
""")
        self.assertNotIn('02:00:00:00:00:01',raw)
        first,end=json.JSONDecoder().raw_decode(raw);second=json.loads(raw[end:])
        a=first['wifi']['radios'][0]['clients'][0]
        b=second['wifi']['radios'][0]['clients'][0]
        self.assertEqual(a['client_id'],b['client_id'])
        self.assertEqual(b['rx_bytes_delta'],'7')
        self.assertEqual(b['tx_bytes_delta'],'0')
        self.assertEqual(b['interval_s'],30)
        self.assertEqual(first['wifi']['radios'][0]['survey']['active_ms'],'1000')
        self.assertEqual(second['wifi']['radios'][0]['survey']['interval_busy_pct'],20)
        self.assert_wire_roundtrip([{'stream':'wifi','seq':i+1,'policy_revision':1,'source_ms':int(v['wifi_uptime_s']*1000),'interval_start_ms':None,'observed_at':None,'status':'partial','detail':v} for i,v in enumerate((first,second))])

    def test_populated_routing_and_connectivity_source_wire_roundtrip(self):
        private_key='A'*43+'='
        fixture={'interface':[
            {'interface':'wan','proto':'dhcp','up':True,'pending':False,'available':True,'uptime':123,'l3_device':'eth0','route':[{'target':'0.0.0.0','mask':0,'nexthop':'192.0.2.1'}]},
            {'interface':'wg0','proto':'wireguard','up':True,'pending':False,'available':True,'uptime':55,'l3_device':'wg0','data':{'private_key':'fixture-private-value'}},
        ]}
        self.fixture.write_tool('ubus',"#!/bin/sh\ncat <<'EOF'\n"+json.dumps(fixture)+"\nEOF\n")
        self.fixture.write_tool('wg',"#!/bin/sh\n[ \"$*\" = 'show wg0 latest-handshakes' ] || exit 1\nprintf '%s\\n' '"+private_key+" 1700000000' '"+'B'*43+"= 0'\n")
        raw=self.shell(r"""
printf 'routing 120000 8 4096 n\nconnectivity 60000 12 4096 k\n' >> "$STATE/limits"
clock_now(){ clock_synced=false; }
# Don't read actual host link configuration or contact network.
collect_link_errors(){ :; }
v2_capture_slow routing && v2_finish_slow routing || exit 204
uget(){ case "$1" in probes_enabled)echo 1;;esac; }
uptime_now(){ uptime=200; }
timeout(){
 case "$4" in
 ping)printf '%s\n' '2 packets transmitted, 1 packets received, 50% packet loss' 'round-trip min/avg/max = 20.0/20.0/20.0 ms';return 1;;
 ping6|nslookup)return 2;;
 esac
 # The parent layer bounds the actual JSON budget and queue utilities too.
 case "$2" in awk|du)command timeout "$@";;*)return 2;;esac
}
v2_capture_slow connectivity && v2_finish_slow connectivity || exit 205
""")
        items={i['stream']:i for i in (json.loads(p.read_text()) for p in (self.state/'spool').glob('*'))}
        wire=json.dumps(items)
        for private in (private_key,'fixture-private-value','192.0.2.1'):
            self.assertNotIn(private,wire)
        rows=items['routing']['detail']['routing_status']['rows']
        wg=next(r for r in rows if r['protocol']=='wireguard')
        self.assertEqual((wg['peers'],wg['peers_ever_handshaken'],wg['peers_never_handshaken']),(2,1,1))
        probe=items['connectivity']['detail']['connectivity']['ipv4']
        self.assertEqual((probe['packets_sent'],probe['packets_received'],probe['loss_pct'],probe['latency_ms']),(2,1,50,20))
        self.assert_wire_roundtrip(list(items.values()))

    def test_populated_pss_and_irq_native_projections_round_trip(self):
        proc=self.state/'proc-fixture'
        proc.mkdir()
        (self.state/'service-map').write_text('101 dnsmasq dnsmasq-full-2.92-r1\n')
        for pid,ppid,name,rss,pss in [(101,1,'dnsmasq',1000,600),(102,101,'helper',400,200),(103,1,'standalone',500,None)]:
            task=proc/str(pid);task.mkdir()
            (task/'status').write_text(f'Name:\t{name}\nPid:\t{pid}\nPPid:\t{ppid}\nVmRSS:\t{rss} kB\n')
            (task/'stat').write_text(f'{pid} ({name}) S '+' '.join(['0']*18+['100'])+'\n')
            if pss is not None:
                (task/'smaps_rollup').write_text(f'Pss: {pss} kB\nPss_Anon: {pss} kB\nPss_File: 0 kB\nPss_Shmem: 0 kB\nSwapPss: 0 kB\nPrivate_Clean: 10 kB\nPrivate_Dirty: 20 kB\nPrivate_Hugetlb: 0 kB\nSwap: 0 kB\n')
        self.shell(r"""
printf 'process_memory 120000 4 16384 o\nhardware 300000 4 12288 o\n' >> "$STATE/limits"
collect_processes(){
 data=$(awk -v read_pss=1 -f "$LIB/process-memory.awk" "$STATE/service-map" "$STATE/proc-fixture/"*/status) || return 1
 printf '%s,"processes_uptime_s":20}\n' "${data%\}}" > "$STATE/process.json"
}
collect_hardware_detail(){
 printf 'CPU0 CPU3\n97: 100 200 ce1\n101: 500 600 DP_EXT_IRQ-1\n' |
  awk -v state="$STATE/irq.previous" -v now=10 -f "$LIB/irq-detail.awk" > "$STATE/irq.json" &&
  mv "$STATE/irq.previous.new" "$STATE/irq.previous" || return 1
 printf 'CPU0 CPU3\n97: 130 230 ce1\n101: 550 620 DP_EXT_IRQ-1\n' |
  awk -v state="$STATE/irq.previous" -v now=20 -f "$LIB/irq-detail.awk" > "$STATE/irq.json" || return 1
 c=$(printf 'entries drop early_drop insert_failed\n00000010 00000002 00000000 ffffffff\n00000010 00000004 00000001 00000001\n' | awk -f "$LIB/conntrack.awk") || return 1
 printf '{"hardware":%s,"conntrack_events":%s,"hardware_uptime_s":20}\n' "$(cat "$STATE/irq.json")" "$c" > "$STATE/hardware.json"
 printf '{"steering":{"irqs":[{"irq":97,"smp_affinity_list":"0,3","effective_affinity_list":"3"}],"queues":[{"interface":"wan","queue":"rx-0","rps_cpus":"f"}],"queue_files_seen":1,"queue_files_reported":1},"steering_uptime_s":20}\n' > "$STATE/steering.json"
}
# Fixed synthetic system projection, no live target capture.
collect_memory_diagnostics(){ json_add_object accounting_kb;json_add_int total 444272;json_close_object;json_add_object kernel_kb;json_add_int SUnreclaim 46240;json_close_object;json_add_array zones;json_close_array;json_add_array free_blocks;json_close_array;json_add_object swap;json_close_object;json_add_array zram;json_close_array;json_add_object sockets;json_close_object; }
collect_cpu_diagnostics(){ :; }
for stream in process_memory hardware;do v2_capture_slow "$stream" && v2_finish_slow "$stream" || exit 204;done
""")
        items={i['stream']:i for i in (json.loads(p.read_text()) for p in (self.state/'spool').glob('*'))}
        p=items['process_memory']['detail']
        self.assertEqual(p['process_accounting'],{'observed':3,'scanned':3,'pss_measured':2,'omitted':0,'rss_kb':1900,'measured_pss_kb':800})
        self.assertEqual(p['process_groups'][0]['pss_kb'],800)
        self.assertEqual(p['process_groups'][0]['members'][0]['uss_kb'],30)
        h=items['hardware']['detail']
        self.assertEqual(h['hardware']['irq_cpu_ids'],[0,3])
        self.assertEqual(h['hardware']['irq_rows'][0]['delta'],[30,30])
        self.assertEqual(h['conntrack_events']['counters']['insert_failed'],'4294967296')
        self.assert_wire_roundtrip(list(items.values()))

    def test_oversized_wifi_keeps_radio_summary_and_original_capture_time(self):
        # Full legal scalar ranges and maximum client/PHY population.
        client={'client_id':'a'*32,'signal_dbm':-55,'rx_bytes':'18446744073709551615',
                'tx_bytes':'18446744073709551615','tx_retries':'18446744073709551615','tx_failed':'18446744073709551615',
                'rx_rate_mbps':99999.99,'tx_rate_mbps':99999.99,'connected_s':'4294967295',
                'rx_phy':'EHT/MCS13/NSS16/320MHz/GI2','tx_phy':'EHT/MCS13/NSS16/320MHz/GI2',
                'interval_s':30,'rx_bytes_delta':'18446744073709551615','tx_bytes_delta':'18446744073709551615',
                'tx_retries_delta':'18446744073709551615','tx_failed_delta':'18446744073709551615'}
        radios=[]
        for r in range(4):
            clients=[{**client,'client_id':f'{r*6+i:032x}'} for i in range(6)]
            for i,c in enumerate(clients):
                if r*6+i>=8:
                    del c['rx_phy'],c['tx_phy']
            radios.append({'name':f'wlan{r}','stations_available':True,'stations':6,'signal_samples':6,
                           'frequency':5180,'width_mhz':160,'signal_avg_dbm':-55,
                           'survey':{'active_ms':'18446744073709551615','busy_ms':'18446744073709551615',
                                     'noise_dbm':-90,'window_s':30,'interval_busy_pct':25},'clients':clients})
        raw={'wifi':{'available':True,'interfaces_complete':True,'country':'IN','phy_detail_limit':8,'phy_detail_reported':8,'radios':radios},'wifi_uptime_s':123.456}
        (self.state/'wifi-fixture').write_text(json.dumps(raw,separators=(',',':'))+'\n')
        self.shell(r"""
collect_wifi(){ cp "$STATE/wifi-fixture" "$STATE/wifi.json"; }
v2_capture_slow wifi && v2_finish_slow wifi || exit 207
""")
        item=json.loads(next((self.state/'spool').glob('*.wifi.*')).read_text())
        self.assertEqual(item['source_ms'],123456)
        self.assertEqual(item['status'],'partial')
        self.assertEqual(item['detail']['wifi']['client_detail_omitted'],'byte_budget')
        self.assertEqual(item['detail']['wifi']['phy_detail_reported'],0)
        self.assertEqual(item['detail']['wifi']['radios'],[{**r,'clients':[]} for r in radios])
        root=Path(__file__).resolve().parents[2]
        result=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';const item=JSON.parse(readFileSync(0,'utf8'));"
            "observationSchema.parse(item);observationSchema.parse({...item,detail:sanitizeCollectorDetail(item.stream,item.detail)});"],
            input=json.dumps(item),text=True,capture_output=True,cwd=root,timeout=20)
        self.assertEqual(result.returncode,0,result.stderr)

    def test_oversized_slow_record_preserves_source_time_and_explicit_reason(self):
        self.shell(r"""
printf 'wifi 120000 8 1024 n\n' > "$STATE/limits"
printf '12345\n{"wifi":{"available":true,"radios":[]},"padding":"' > "$STATE/slow.result"
awk 'BEGIN{for(i=0;i<1500;i++)printf "x"}' >> "$STATE/slow.result"
printf '"}\n' >> "$STATE/slow.result"
v2_finish_slow wifi || exit 210
v2_total_loss
""")
        item=json.loads(next((self.state/'spool').glob('*')).read_text())
        self.assertEqual(item['source_ms'],12345)
        self.assertEqual(item['status'],'unavailable')
        self.assertEqual(item['detail'],{'collection_failure':True,'reason':'byte_budget'})
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertFalse((self.state/'slow.result').exists())

    def test_slow_failure_journal_recovers_before_ledger_commit(self):
        self.shell(r"""
v2_coverage_apply(){ kill -KILL $$; }
v2_record_slow_failure wifi 12345 byte_budget
""",crash=True)
        self.assertTrue((self.state/'failure-journal').exists())
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertFalse((self.state/'failure-journal').exists())
        self.assertEqual(list((self.state/'spool').glob('*')),[])

    def test_slow_failure_journal_recovers_after_marker_publication(self):
        self.shell(r"""
rm(){
    case "$*" in "-f $STATE/failure-journal")kill -KILL $$;;esac
    command rm "$@"
}
v2_record_slow_failure wifi 12345 byte_budget
""",crash=True)
        self.assertTrue((self.state/'failure-journal').exists())
        items=[json.loads(p.read_text()) for p in (self.state/'spool').glob('*')]
        self.assertEqual(len(items),1)
        self.assertEqual(items[0]['source_ms'],12345)
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        self.assertFalse((self.state/'failure-journal').exists())

    def test_failed_ledger_write_does_not_trigger_second_failure_marker(self):
        self.shell(r"""
v2_coverage_apply(){ return 1; }
v2_record_slow_failure wifi 12345 byte_budget && exit 211
v2_failed_slow wifi && exit 212
test -s "$STATE/failure-journal"
""")
        self.assertFalse(list((self.state/'spool').glob('*')))
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')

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

    def test_core_collectors_reject_timed_out_and_oversized_reads(self):
        self.shell(r"""
timeout(){
    case "$*" in *'cpu.awk'*|*'memory.awk'*) return 124;; esac
    command timeout "$@"
}
printf 'old baseline\n' > "$STATE/cpu.previous"
if v2_capture cpu;then exit 51;fi
if v2_capture memory;then exit 52;fi
test ! -e "$STATE/cpu.previous" && test ! -e "$STATE/cpu.json" && test ! -e "$STATE/memory.json" || exit 53
timeout(){
    case "$*" in *'cpu.awk'*|*'memory.awk'*) dd if=/dev/zero bs=1024 count=128 2>/dev/null;return $?;; esac
    command timeout "$@"
}
if v2_capture cpu;then exit 54;fi
if v2_capture memory;then exit 55;fi
test -z "$(ls -A "$STATE/spool")" || exit 56
""")

    def test_native_core_collectors_produce_v2_envelope(self):
        self.shell(r'''
v2_capture cpu || exit 23
v2_capture memory || exit 24
v2_capture traffic || exit 25
printf 'temperature 60000 12 2048 n\n' >> "$STATE/limits"
v2_capture temperature || exit 25
v2_now;now_ms=$((now_ms+60000));v2_seal || exit 26
''')
        batch=json.loads((self.state/'pending').read_text())
        self.assertEqual({i['stream'] for i in batch['items']},{'cpu','memory','traffic','temperature'})
        self.assertTrue(all(i['source_ms']<=batch['sent_uptime_ms'] for i in batch['items']))
        self.assertIsNone(next(i for i in batch['items'] if i['stream']=='traffic')['values']['rx_bytes_delta'])
        root=Path(__file__).resolve().parents[2]
        proc=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {batchV2Schema} from './packages/shared/src/v2/wire.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';"
            "const b=batchV2Schema.parse(JSON.parse(readFileSync(0,'utf8')));"
            "for(const i of b.items)if(i.detail)i.detail=sanitizeCollectorDetail(i.stream,i.detail);batchV2Schema.parse(b);"],
            input=json.dumps(batch),text=True,capture_output=True,cwd=root,timeout=20)
        self.assertEqual(proc.returncode,0,proc.stderr)

    def test_seal_discards_proven_oversize_without_blocking_later_points(self):
        self.shell(r'''
# Simulate a record retained under an older, larger item budget.
sed 's/memory 60000 12 1024 k/memory 60000 12 4096 k/' "$STATE/limits" > "$STATE/limits.new"
mv "$STATE/limits.new" "$STATE/limits"
large=$(printf '%02000d' 0)
v2_emit memory 10000 null partial ",\"detail\":{\"old_field\":\"$large\"}" || exit 1
v2_emit memory 20000 null valid ',"values":{"mem_total_kb":100,"mem_available_kb":50}' || exit 2
v2_emit traffic 20000 10000 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 3
sed 's/memory 60000 12 4096 k/memory 60000 12 1024 k/' "$STATE/limits" > "$STATE/limits.new"
mv "$STATE/limits.new" "$STATE/limits"
now_ms=60000;v2_seal || exit 4
test "$(v2_total_loss)" = 1 || exit 5
before=$(sha256sum "$STATE/pending")
v2_seal || exit 6
test "$before" = "$(sha256sum "$STATE/pending")"
''')
        batch=json.loads((self.state/'pending').read_text())
        self.assertEqual([i['seq'] for i in batch['items']],[3,2])
        self.assertEqual(len(list((self.state/'spool').glob('*'))),2)
        self.assertEqual(int(self.shell('v2_total_loss').strip()),1)

    def test_coincident_seal_and_state_budget_with_pinned_copies(self):
        result=self.shell(r'''
printf 'logs 60000 100 2048 n\ncritical 15000 16 2048 c\n' >> "$STATE/limits"
whole_state_limit=1048576
spool_ceiling=524288
queue_limit=$spool_ceiling
message=$(printf '%01000d' 0)
for i in $(seq 1 12);do
  v2_emit traffic "$((i*10000))" "$(((i-1)*10000))" valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"7"}' || exit 1
done
for i in $(seq 1 100);do
  v2_emit logs 100000 null valid ",\"detail\":{\"severity\":5,\"service\":\"kernel\",\"message\":\"$message\",\"count\":1}" || exit 2
done
for i in $(seq 1 16);do
  v2_emit critical 100000 null valid ",\"detail\":{\"severity\":2,\"service\":\"kernel\",\"message\":\"$message\",\"count\":1}" || exit 3
done
now_ms=240000;v2_seal || exit 4
before=$(sha256sum "$STATE/pending")
gzip -c "$STATE/pending" > "$STATE/pending.gz" || exit 5
dd if=/dev/zero of="$STATE/cache-fixture" bs=1024 count=288 2>/dev/null || exit 6
v2_state_budget || exit 7
while read -r name;do test -f "$STATE/spool/$name" || exit 8;done < "$STATE/selected"
test "$before" = "$(sha256sum "$STATE/pending")" || exit 9
v2_status "$STATE" || exit 10
cat "$STATE/status.json"
''')
        status=json.loads(result)
        batch=json.loads((self.state/'pending').read_text())
        self.assertEqual(sum(i['stream']=='traffic' for i in batch['items']),12)
        self.assertLessEqual(len(batch['items']),128)
        self.assertGreater(len(batch['items']),20)
        self.assertGreater(status['dropped_samples'],0)
        self.assertLessEqual(status['queue_bytes'],status['queue_limit_bytes'])
        self.assertLessEqual(status['state_bytes'],status['state_limit_bytes'])
        print('V2-27 allocated fixture:',json.dumps({k:status[k] for k in ('queue_bytes','queue_limit_bytes','state_bytes','state_limit_bytes','dropped_samples')}))
        root=Path(__file__).resolve().parents[2]
        proc=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {batchV2Schema} from './packages/shared/src/v2/wire.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';"
            "const b=batchV2Schema.parse(JSON.parse(readFileSync(0,'utf8')));"
            "for(const i of b.items)if(i.detail)i.detail=sanitizeCollectorDetail(i.stream,i.detail);batchV2Schema.parse(b);"],
            input=json.dumps(batch),text=True,capture_output=True,cwd=root,timeout=20)
        self.assertEqual(proc.returncode,0,proc.stderr)

    def test_queue_pressure_cannot_evict_pending_files(self):
        self.shell(r'''
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 30
now_ms=60000;v2_seal || exit 31
queue_limit=12288
for i in 1 2 3 4 5 6;do v2_emit wifi 60000 null valid ',"detail":{"stations":[]}' || exit 32;done
while read -r name;do test -f "$STATE/spool/$name" || exit 33;done < "$STATE/selected"
test "$(v2_total_loss)" -gt 0
''')
        self.assertTrue((self.state/'pending').exists())
        self.assertGreater(int(self.shell('v2_total_loss').strip()),0)

    def test_slow_collector_keeps_its_source_timestamp(self):
        self.shell(r'''
v2_capture_slow wifi || exit 40
v2_finish_slow wifi || exit 41
''')
        items=[json.loads(p.read_text()) for p in (self.state/'spool').glob('*')]
        self.assertEqual(len(items),1)
        self.assertEqual(items[0]['source_ms'],round(items[0]['detail']['wifi_uptime_s']*1000))
        self.assertEqual(items[0]['status'],'partial' if items[0]['detail']['wifi']['available'] else 'unavailable')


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


    def structural_scan(self,body=''):
        return self.shell("printf 'structural 60000 8 16384 n\\n' >> \"$STATE/limits\"\n"+body+'\nv2_structural_emit timezone \'{"zone":"UTC"}\' || exit 247')

    def test_structural_immediate_eviction_does_not_suppress_retry(self):
        self.structural_scan('queue_limit=0')
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        witness=(self.state/'structural-timezone').read_text().split()[-1]
        self.assertFalse((self.state/'spool'/witness).exists())
        self.structural_scan()
        self.structural_scan()
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)

    def test_structural_later_eviction_retries_unchanged_state(self):
        self.structural_scan()
        self.shell('queue_limit=0;v2_trim || :')
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.structural_scan()
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)

    def test_structural_publication_restart_preserves_hint(self):
        self.shell(r"""
printf 'structural 60000 8 16384 n\n' >> "$STATE/limits"
mv(){
 case "$2" in "$STATE/spool/"*.structural.*)command mv "$@" || return 1;kill -KILL $$;;esac
 command mv "$@"
}
v2_structural_emit timezone '{"zone":"UTC"}'
""",crash=True)
        before=next((self.state/'spool').glob('*')).read_bytes()
        self.structural_scan()
        self.assertEqual([p.read_bytes() for p in (self.state/'spool').glob('*')],[before])

    def test_structural_unpublished_hint_does_not_suppress_retry(self):
        self.shell(r"""
printf 'structural 60000 8 16384 n\n' >> "$STATE/limits"
mv(){
 case "$2" in "$STATE/spool/"*.structural.*)kill -KILL $$;;esac
 command mv "$@"
}
v2_structural_emit timezone '{"zone":"UTC"}'
""",crash=True)
        self.structural_scan()
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)

    def structural_receipt(self,status,reason=None):
        self.shell("printf 'structural 60000 8 16384 n\\n' >> \"$STATE/limits\";now_ms=9999999999999;v2_seal || exit 248")
        batch=json.loads((self.state/'pending').read_text())
        items=[dict(stream=i['stream'],seq=i['seq'],status=status,**({'reason':reason} if reason else {})) for i in batch['items']]
        (self.state/'response').write_text(json.dumps(dict(schema_version=2,device_id=batch['device_id'],batch_id=batch['batch_id'],items=items)))

    def test_structural_accepted_receipt_suppresses_unchanged_state(self):
        self.structural_scan()
        self.structural_receipt('stored')
        self.shell('v2_ack || exit 249')
        self.assertTrue((self.state/'structural-timezone').read_text().endswith(' -\n'))
        self.structural_scan()
        self.assertFalse(list((self.state/'spool').glob('*')))

    def test_structural_rejected_receipt_retries_unchanged_state(self):
        self.structural_scan()
        self.structural_receipt('rejected','capacity_priority')
        self.shell('v2_ack || exit 250')
        self.assertFalse((self.state/'structural-timezone').exists())
        self.structural_scan()
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)

    def test_structural_old_ack_does_not_overwrite_newer_fingerprint(self):
        self.structural_scan()
        self.structural_receipt('stored')
        self.shell(r"""
printf 'structural 60000 8 16384 n\n' >> "$STATE/limits"
v2_structural_emit timezone '{"zone":"Asia/Kolkata"}' || exit 251
""")
        before=(self.state/'structural-timezone').read_bytes()
        self.shell('v2_ack || exit 252')
        self.assertEqual((self.state/'structural-timezone').read_bytes(),before)
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)

    def test_structural_ack_restart_preserves_accepted_witness(self):
        self.structural_scan()
        self.structural_receipt('duplicate')
        self.shell(r"""
rm(){
 case "$*" in "-f $STATE/spool/"*)command rm "$@" || return 1;kill -KILL $$;;esac
 command rm "$@"
}
v2_ack
""",crash=True)
        self.shell('test ! -e "$STATE/pending" && test ! -e "$STATE/ack-journal"')
        self.structural_scan()
        self.assertFalse(list((self.state/'spool').glob('*')))

    def test_reader_epoch_health_preserves_provenance(self):
        detail=json.loads(self.shell(r"""
printf '11111111-1111-4111-8111-111111111111\n' > "$STATE/log-reader-epoch"
printf '12\n' > "$STATE/log-dropped"
: > "$STATE/log-backlog-uncertain"
v2_capture_slow agent_health || exit 254
cat "$STATE/v2-health.json"
"""))
        self.assertEqual(detail['reader_epoch'],'11111111-1111-4111-8111-111111111111')
        self.assertEqual(detail['reader_dropped_occurrences'],12)
        self.assertTrue(detail['reader_backlog_discard_uncertain'])

    def log_chunk(self, rows, slot=1):
        if not (self.state/'producer').exists(): self.shell('true')
        path=self.state/'logs'/f'{slot}.ready'
        path.parent.mkdir(exist_ok=True)
        path.write_text(''.join((json.dumps(r) if isinstance(r,dict) else r)+'\n' for r in rows))
        return path

    @staticmethod
    def log_record(message='fixture',severity=5,count=1):
        return dict(uptime_s=10,severity=severity,service='kernel',message=message,count=count,first_at=None,last_at=None)

    def log_import(self,body='',crash=False):
        return self.shell("printf 'logs 60000 100 2048 n\\ncritical 15000 16 2048 c\\n' >> \"$STATE/limits\"\nlogs_enabled=1\n"+body+'\nv2_import_logs || exit 244',crash=crash)

    def test_log_import_restart_after_publication_preserves_sequence_identity(self):
        self.log_chunk([self.log_record('first'),self.log_record('second',2)])
        self.log_import(r"""
mv(){
 case "$2" in "$STATE/spool/"*.logs.*)command mv "$@" || return 1;kill -KILL $$;;esac
 command mv "$@"
}
""",crash=True)
        first=next((self.state/'spool').glob('*')).read_bytes()
        self.assertTrue((self.state/'log-import.ready').exists())
        self.log_import()
        items=[json.loads(p.read_text()) for p in (self.state/'spool').glob('*')]
        self.assertEqual(sorted(i['detail']['message'] for i in items),['first','second'])
        self.assertIn(first,[p.read_bytes() for p in (self.state/'spool').glob('*')])
        self.assertFalse((self.state/'log-import.ready').exists())
        self.log_import()
        self.assertEqual(len(list((self.state/'spool').glob('*'))),2)

    def test_log_import_restart_before_publication_does_not_skip_record(self):
        self.log_chunk([self.log_record('first')])
        self.log_import(r"""
mv(){
 case "$2" in "$STATE/spool/"*.logs.*)kill -KILL $$;;esac
 command mv "$@"
}
""",crash=True)
        self.log_import()
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        self.assertEqual(json.loads(next((self.state/'spool').glob('*')).read_text())['detail']['message'],'first')

    def test_log_import_restart_after_last_cursor_before_chunk_cleanup(self):
        self.log_chunk([self.log_record('first')])
        self.log_import(r"""
rm(){
 case "$*" in "-f $STATE/log-import.ready")kill -KILL $$;;esac
 command rm "$@"
}
""",crash=True)
        self.log_chunk([self.log_record('reused ring slot')])
        self.log_import()
        self.log_import()
        items=[json.loads(p.read_text()) for p in (self.state/'spool').glob('*')]
        self.assertEqual(sorted(i['detail']['message'] for i in items),['first','reused ring slot'])

    def test_log_import_malformed_failure_recovery_is_idempotent(self):
        self.log_chunk(['not-json',self.log_record('valid')])
        self.log_import(r"""
mv(){
 case "$2" in "$STATE/coverage.tsv")command mv "$@" || return 1;kill -KILL $$;;esac
 command mv "$@"
}
""",crash=True)
        self.log_import()
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')

    def test_log_import_invalid_count_is_unknown_not_fabricated_occurrence(self):
        self.log_chunk([self.log_record('invalid',count=0),self.log_record('valid',count=3)])
        self.log_import()
        items=[json.loads(p.read_text()) for p in (self.state/'spool').glob('*')]
        self.assertEqual([(i['detail']['message'],i['detail']['count']) for i in items],[('valid',3)])
        self.assertTrue((self.state/'log-backlog-uncertain').exists())
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')

    def test_log_import_budget_omits_message_preserves_group_count(self):
        self.log_chunk([self.log_record('\\'*1024,2,19)])
        self.log_import()
        item=json.loads(next((self.state/'spool').glob('*')).read_text())
        self.assertEqual(item['detail']['message'],'[message omitted: byte budget]')
        self.assertEqual(item['detail']['message_omitted'],'byte_budget')
        self.assertEqual(item['detail']['count'],19)
        self.assertEqual(self.shell('v2_total_loss').strip(),'0')
        root=Path(__file__).resolve().parents[2]
        result=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';const i=observationSchema.parse(JSON.parse(readFileSync(0,'utf8')));"
            "observationSchema.parse({...i,detail:sanitizeCollectorDetail(i.stream,i.detail)});"],
            input=json.dumps(item),text=True,capture_output=True,cwd=root,timeout=20)
        self.assertEqual(result.returncode,0,result.stderr)

    def test_log_privacy_discards_raw_backlog_and_marks_uncertainty(self):
        self.log_chunk([self.log_record('first'),self.log_record('unread')])
        self.log_import(r"""
mv(){
 case "$2" in "$STATE/spool/"*.logs.*)command mv "$@" || return 1;kill -KILL $$;;esac
 command mv "$@"
}
""",crash=True)
        self.log_chunk([self.log_record('new raw slot')])
        self.shell('v2_purge_streams logs || exit 245')
        self.log_import()
        self.assertFalse(list((self.state/'spool').glob('*')))
        self.assertFalse(list((self.state/'logs').glob('*.ready')))
        self.assertFalse((self.state/'log-import.ready').exists())
        detail=json.loads(self.shell(r"""
printf 'agent_health 120000 8 4096 k\n' >> "$STATE/limits"
v2_capture_slow agent_health || exit 246
cat "$STATE/v2-health.json"
"""))
        self.assertTrue(detail['reader_backlog_discard_uncertain'])
        self.assertEqual(detail['local_loss_count'],1)

    def test_log_import_rejects_oversized_raw_chunk_without_restart_loop(self):
        self.log_chunk(['x'*16001])
        self.log_import()
        self.assertFalse((self.state/'log-import.ready').exists())
        self.assertTrue((self.state/'log-backlog-uncertain').exists())
        self.log_chunk([self.log_record('valid')])
        self.log_import()
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)

    def test_log_import_cursor_is_committed_before_queue_eviction(self):
        self.log_chunk([self.log_record('first')])
        self.log_import(r"""
queue_limit=0
v2_coverage_apply(){ kill -KILL $$; }
""",crash=True)
        self.assertEqual((self.state/'log-import.cursor').read_text().strip(),'1')
        self.log_import()
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertFalse(list((self.state/'spool').glob('*')))

    def test_slow_worker_fairness_and_skipped_slots(self):
        result=self.shell(r'''
printf 'cpu 60000 10000 0\nwifi 120000 30000 0\nsqm 60000 15000 0\nhardware 300000 300000 0\n' > "$STATE/policies"
v2_choose_slow 300000 || exit 70
echo "$slow_choice";v2_mark_attempt "$slow_choice" "$slow_slot" "$slow_ordinal"
v2_choose_slow 330000 || exit 71
echo "$slow_choice";v2_mark_attempt "$slow_choice" "$slow_slot" "$slow_ordinal"
v2_choose_slow 360000 || exit 72
echo "$slow_choice";v2_mark_attempt "$slow_choice" "$slow_slot" "$slow_ordinal"
v2_choose_slow 390000 || exit 73
echo "$slow_choice";v2_mark_attempt "$slow_choice" "$slow_slot" "$slow_ordinal"
v2_coverage_read totals | awk '{print $2}'
''')
        self.assertEqual(result.splitlines(),['wifi','sqm','hardware','wifi','2'])

    def test_batch_reserves_other_streams_and_preserves_caps(self):
        self.shell(r'''
printf 'cpu 60000 12 4096 k\nmemory 60000 12 1024 k\ntraffic 60000 12 4096 a\nwifi 120000 8 12288 n\nhardware 300000 4 12288 o\n' > "$STATE/limits"
# Large core backlog would exhaust the old strictly priority-ordered seal.
blob=$(printf '%03000d' 0)
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13;do
  v2_emit cpu 10000 0 valid ",\"values\":{\"cpu_pct\":0,\"load1\":0},\"detail\":{\"fixture\":\"$blob\"}" || exit 74
done
blob=$(printf '%010000d' 0)
for i in 1 2 3 4 5 6 7 8 9;do
  v2_emit wifi 30000 null partial ",\"detail\":{\"fixture\":\"$blob\"}" || exit 75
done
v2_emit hardware 30000 null partial ',"detail":{"fixture":true}' || exit 76
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 77
v2_emit memory 300000 null valid ',"values":{"mem_total_kb":100,"mem_available_kb":50}' || exit 78
now_ms=300000;v2_seal || exit 79
''')
        batch=json.loads((self.state/'pending').read_text())
        streams=[i['stream'] for i in batch['items']]
        self.assertEqual(streams[0],'traffic')
        self.assertIn('hardware',streams)
        self.assertNotIn('memory',streams)
        self.assertLessEqual(streams.count('cpu'),12)
        self.assertLessEqual(streams.count('wifi'),8)
        self.assertLessEqual(len(batch['items']),128)
        for stream in set(streams):
            ids=[i['seq'] for i in batch['items'] if i['stream']==stream]
            self.assertEqual(ids,sorted(ids))
        self.assertEqual(len((self.state/'selected').read_text().splitlines()),len(streams))

    def test_bulk_eviction_preserves_priority_and_pinned_records(self):
        self.shell(r'''
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 80
now_ms=60000;v2_seal || exit 81
printf 'hardware 300000 4 12288 o\n' >> "$STATE/limits"
v2_emit cpu 20000 10000 valid ',"values":{"cpu_pct":1,"load1":0}' || exit 83
queue_limit=$(du -sk "$STATE/spool");queue_limit=${queue_limit%%[!0-9]*};limit=$((queue_limit*1024));queue_limit=1572864
for i in 1 2 3 4 5 6;do v2_emit hardware 30000 null partial ',"detail":{}' || exit 82;done
queue_limit=$limit;v2_trim || exit 84
''')
        retained=[json.loads(p.read_text())['stream'] for p in (self.state/'spool').glob('*')]
        self.assertIn('traffic',retained)
        self.assertIn('cpu',retained)
        self.assertNotIn('hardware',retained)
        self.assertEqual(int(self.shell('v2_total_loss').strip()),6)


    def test_eviction_journal_recovers_before_ledger_commit(self):
        self.shell(r"""
v2_emit wifi 10000 null partial ',"detail":{}' || exit 220
v2_coverage_apply(){ kill -KILL $$; }
queue_limit=0;v2_trim
""",crash=True)
        self.assertTrue((self.state/'eviction-journal').exists())
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertFalse((self.state/'eviction-journal').exists())
        self.assertFalse(list((self.state/'spool').glob('*')))

    def test_eviction_journal_recovers_after_partial_delete(self):
        self.shell(r"""
v2_emit wifi 10000 null partial ',"detail":{}' || exit 221
v2_emit wifi 20000 null partial ',"detail":{}' || exit 222
rm(){
  case "$*" in "-f $STATE/spool/"*)
    command rm "$@" || return 1
    kill -KILL $$;;
  esac
  command rm "$@"
}
queue_limit=0;v2_trim
""",crash=True)
        self.assertTrue((self.state/'eviction-journal').exists())
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        self.assertEqual(self.shell('v2_total_loss').strip(),'2')
        self.assertEqual(self.shell('v2_total_loss').strip(),'2')
        self.assertFalse(list((self.state/'spool').glob('*')))

    def test_pressure_defers_optional_slots_but_not_core(self):
        result=self.shell(r'''
printf 'pressure 60000 30000 0\nprocess_memory 120000 120000 0\n' > "$STATE/policies"
v2_mark_attempt pressure 0 0;v2_mark_attempt process_memory 0 0
adaptive_active=1
v2_choose_slow 120000 || exit 85
echo "$slow_choice";v2_mark_attempt "$slow_choice" "$slow_slot" "$slow_ordinal"
v2_choose_slow 120000 && exit 86
adaptive_active=0
v2_choose_slow 120000 || exit 87
echo "$slow_choice"
adaptive_active=1
v2_choose_slow 240000 || exit 88
echo "$slow_choice";v2_mark_attempt "$slow_choice" "$slow_slot" "$slow_ordinal"
''')
        self.assertEqual(result.splitlines(),['pressure','process_memory','process_memory'])

    def test_pressure_payload_preserves_both_observation_times(self):
        self.shell(r'''
printf 'pressure 60000 12 8192 k\n' >> "$STATE/limits"
collect_memory_activity(){ printf '{"memory_activity":{"uptime_s":10,"window_s":null}}\n' > "$STATE/memory-activity.json"; }
collect_softnet(){ printf '{"softnet":{"uptime_s":11,"window_s":null,"cores":[]}}\n' > "$STATE/softnet.json"; }
uptime_now(){ uptime=12; }
v2_capture_slow pressure && v2_finish_slow pressure || exit 89
''')
        item=json.loads(next((self.state/'spool').glob('*')).read_text())
        self.assertEqual(item['source_ms'],12000)
        self.assertEqual(item['detail']['memory_activity']['uptime_s'],10)
        self.assertEqual(item['detail']['softnet']['uptime_s'],11)

    def test_pressure_extreme_population_preserves_memory_and_network_sources(self):
        limit=9007199254740991
        names=('pgmajfault pgfault pswpin pswpout oom_kill pgscan_kswapd pgsteal_kswapd pgscan_direct '
               'pgsteal_direct pgscan_proactive pgsteal_proactive compact_stall compact_fail compact_success '
               'workingset_refault_anon workingset_refault_file allocstall_dma allocstall_dma32 allocstall_normal '
               'allocstall_movable allocstall_highmem allocstall_device').split()
        memory={'uptime_s':10,'window_s':1,'vm':[{'name':n,'total':limit,'delta':limit,'per_s':limit} for n in names],
                'slab':{k:limit for k in ('total_kb','reclaimable_kb','unreclaimable_kb','reclaimable_delta_kb','unreclaimable_delta_kb')},
                'swap':{'total_kb':limit,'free_kb':limit},
                'psi':[{'resource':r,'scope':s,'avg10':100,'avg60':100,'avg300':100,'total_usec':limit,'delta_usec':1000000,'interval_pct':100}
                       for r,s in [('cpu','some'),('memory','some'),('memory','full'),('io','some'),('io','full')]],
                'zram':[{'name':'zram'+str(i),**{k:limit for k in ('original_bytes','compressed_bytes','allocated_bytes','limit_bytes','peak_bytes','same_pages','pages_compacted','huge_pages','huge_pages_since','failed_reads','failed_writes','invalid_io','notify_free')},'compression_ratio':1,'effective_ratio':1} for i in range(4)]}
        net={'uptime_s':11,'window_s':1,'cores':[{'cpu':i,**{k:4294967295 for k in ('processed_delta','dropped_delta','time_squeeze_delta','received_rps_delta','flow_limit_delta','backlog','input_queue','process_queue')}} for i in range(16)],
             'invalid_rows':0,'omitted_rows':0,'softirq':[{'cpu':i,'rx_delta':4294967295,'tx_delta':4294967295} for i in range(16)]}
        for name,value in [('memory-pressure-fixture',{'memory_activity':memory}),('softnet-pressure-fixture',{'softnet':net})]:
            (self.state/name).write_text(json.dumps(value,separators=(',',':'))+'\n')
        self.shell(r"""
printf 'pressure 60000 12 8192 k\n' >> "$STATE/limits"
collect_memory_activity(){ cp "$STATE/memory-pressure-fixture" "$STATE/memory-activity.json"; }
collect_softnet(){ cp "$STATE/softnet-pressure-fixture" "$STATE/softnet.json"; }
uptime_now(){ uptime=12; }
v2_capture_slow pressure && v2_finish_slow pressure || exit 89
""")
        item=json.loads(next((self.state/'spool').glob('*.pressure.*')).read_text())
        self.assertEqual(item['source_ms'],12000)
        self.assertEqual(item['status'],'partial')
        self.assertEqual(item['detail']['memory_activity'],{**memory,'vm':[],'zram':[],'detail_omitted':'combined_byte_budget'})
        self.assertEqual(item['detail']['softnet'],net)
        root=Path(__file__).resolve().parents[2]
        result=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';const item=JSON.parse(readFileSync(0,'utf8'));"
            "observationSchema.parse(item);observationSchema.parse({...item,detail:sanitizeCollectorDetail(item.stream,item.detail)});"],
            input=json.dumps(item),text=True,capture_output=True,cwd=root,timeout=20)
        self.assertEqual(result.returncode,0,result.stderr)

    def test_capacity_shedding_ack_preserves_accounting(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 90
v2_emit cpu 10000 0 valid ',"values":{"cpu_pct":5,"load1":1}' || exit 91
now_ms=60000;v2_seal || exit 92
""")
        batch=json.loads((self.state/'pending').read_text())
        response={'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],
                  'items':[{'stream':i['stream'],'seq':i['seq'],'status':'rejected','reason':'capacity_priority'} for i in batch['items']]}
        (self.state/'response').write_text(json.dumps(response))
        self.shell('v2_ack && exit 93; test -s "$STATE/pending"')
        self.assertEqual(len(list((self.state/'spool').glob('*'))),2)
        for item in response['items']:
            if item['stream']=='traffic':
                item['status']='stored';del item['reason']
        (self.state/'response').write_text(json.dumps(response))
        self.shell('v2_ack || exit 94; test ! -e "$STATE/pending"')
        self.assertEqual(len(list((self.state/'spool').glob('*'))),0)
        self.assertEqual((self.state/'last_rejected').read_text().strip(),'1')

    def test_saved_log_consent_distinguishes_missing_from_failed_configuration(self):
        self.shell(r"""
logs_enabled=1
uci(){ case "$*" in *'get nicx-telemetry.main.logs_enabled') return 1;;*'show nicx-telemetry.main') printf 'nicx-telemetry.main=telemetry\n';;*)return 1;;esac; }
v2_log_consent || exit 41
uci(){ return 1; }
if v2_log_consent;then exit 42;fi
uci(){ case "$*" in *'get nicx-telemetry.main.logs_enabled') printf '0\n';;*)return 1;;esac; }
if v2_log_consent;then exit 43;fi
""")

    def test_pressure_check_operates_without_published_core_streams(self):
        self.shell(r"""
adaptive_sampling=1
sample_interval=10
queue_limit=524288
: > "$STATE/policies"
v2_now
# Mock bounded observations, not the protection state machine.
v2_scalar(){ case "$2" in '@.cpu_pct') echo 99;;'@.mem_total_kb') echo 1000;;'@.mem_available_kb') echo 800;;esac; }
for i in 1 2 3;do v2_pressure_check;done
test "$adaptive_active" = 1 || exit 44
v2_scalar(){ case "$2" in '@.cpu_pct') echo 10;;'@.mem_total_kb') echo 1000;;'@.mem_available_kb') echo 800;;esac; }
for i in 1 2 3 4 5 6;do v2_pressure_check;done
test "$adaptive_active" = 0 || exit 45
test -z "$(ls -A "$STATE/spool")" || exit 46
""")

    def test_diagnostic_poll_preserves_receipt_and_consent(self):
        result=self.shell(r"""
remote_v2_diagnostics=0
printf '{"fixture":"ack"}\n' > "$STATE/response"
v2_send(){ return 99; }
v2_after_upload || exit 95
test ! -e "$STATE/diagnostic-job" || exit 96
remote_v2_diagnostics=1
v2_now(){ now_ms=120000; }
v2_send(){ printf '{"request":{"id":"00000000-0000-4000-8000-000000000099","kind":"system","expires_at":"2026-12-01T11:00:00Z"}}\n' > "$STATE/response"; }
v2_after_upload || exit 97
v2_accept_diagnostic_offer || exit 97
cat "$STATE/response"
cat "$STATE/diagnostic-job"
v2_now(){ now_ms=180000; }
v2_send(){ return 1; }
v2_after_upload || exit 98
cat "$STATE/response"
""")
        self.assertEqual(result.splitlines(),['{"fixture":"ack"}','00000000-0000-4000-8000-000000000099 system','{"fixture":"ack"}'])

    def test_diagnostic_poll_rejects_malformed_or_extra_claim_fields(self):
        job={'id':'00000000-0000-4000-8000-000000000099','kind':'system','expires_at':'2026-12-01T11:00:00+00:00'}
        cases=[{'request':None}, {'request':{**job,'command':'fixture'}},
               {'request':{**job,'kind':'arbitrary'}}, {'request':{**job,'id':'------------------------------------'}},
               {'request':{**job,'id':job['id']+'\nextra'}},
               {'request':{**job,'expires_at':42}}, {'request':{**job,'expires_at':'not-a-time'}},
               {'request':job,'other':True}, {'request':{'id':job['id'],'kind':'system'}}]
        for bad in cases:
            (self.state/'fixture-poll').write_text(json.dumps(bad))
            self.shell(r"""
remote_v2_diagnostics=1
printf '{"fixture":"ack"}\n' > "$STATE/response"
rm -f "$STATE/diagnostic-poll-at"
v2_now(){ now_ms=120000; }
v2_send(){ cp "$STATE/fixture-poll" "$STATE/response"; }
v2_after_upload || exit 1
test ! -e "$STATE/diagnostic-offer" || exit 2
v2_accept_diagnostic_offer || exit 2
test ! -e "$STATE/diagnostic-job" || exit 2
grep -q '"fixture":"ack"' "$STATE/response" || exit 3
""")
        (self.state/'fixture-poll').write_text(json.dumps({'request':job}))
        self.shell(r"""
remote_v2_diagnostics=1
v2_now(){ now_ms=180000; }
v2_send(){ cp "$STATE/fixture-poll" "$STATE/response"; }
v2_after_upload || exit 1
test -s "$STATE/diagnostic-offer" || exit 2
v2_accept_diagnostic_offer || exit 2
test -s "$STATE/diagnostic-job" || exit 2
""")

    def test_v2_log_reader_suppresses_alternate_private_content(self):
        awk=[os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']
        prefix='Wed Nov 25 10:00:00 2026 daemon.err '
        messages=['AKIA'+'A'*16,'AIza'+'A'*35,'sk_live_fixture','npm_fixture',
                  'ssh-ed25519 AAAAfixture','ftp://private.example/path','admin@private.example']
        data=''.join(prefix+'kernel: '+m+'\n' for m in messages)
        data+=prefix+'DNSMASQ: private.example\n'+prefix+'kernel: ordinary queue failure\n'
        r=subprocess.run(awk+['-v','private_v2=1','-v','no_wall=1','-v','threshold=7','-v','uptime=50','-f',str(self.fixture.lib/'logs.awk')],input=data,text=True,capture_output=True,check=True)
        rows=[json.loads(x) for x in r.stdout.splitlines()]
        self.assertEqual(sum(x['count'] for x in rows),len(messages)+1)
        self.assertEqual({x['message'] for x in rows},{'[credential-bearing log redacted]','ordinary queue failure'})

    def test_diagnostic_publication_witness_prevents_restart_recapture(self):
        self.shell(r"""
remote_v2_diagnostics=1
printf 'diagnostics 15000 2 16384 o\n' >> "$STATE/limits"
printf '00000000-0000-4000-8000-000000000099 system\n' > "$STATE/diagnostic-job"
printf '{"status":"unavailable_or_oversize"}\n' > "$STATE/diagnostic-capture"
mv(){
 command mv "$@" || return 1
 case "$2" in "$STATE/spool/"*.diagnostics.*)kill -KILL $$;;esac
}
v2_finish_diagnostic
""",crash=True)
        self.assertEqual(len(list((self.state/'spool').glob('*.diagnostics.*'))),1)
        self.shell(r"""
remote_v2_diagnostics=1
printf '{"fixture":"ack"}\n' > "$STATE/response"
v2_now(){ now_ms=120000; }
v2_send(){ printf '{"request":{"id":"00000000-0000-4000-8000-000000000099","kind":"system","expires_at":"2026-12-01T11:00:00Z"}}\n' > "$STATE/response"; }
v2_after_upload || exit 241
v2_accept_diagnostic_offer || exit 241
test ! -e "$STATE/diagnostic-job" || exit 242
# Missing witness after privacy/eviction does not pretend delivery.
v2_purge_diagnostics || exit 243
v2_now(){ now_ms=180000; }
v2_after_upload || exit 244
v2_accept_diagnostic_offer || exit 244
test -s "$STATE/diagnostic-job" || exit 245
""")

    def test_diagnostic_finish_rechecks_session_consent(self):
        self.shell(r"""
remote_v2_diagnostics=0
printf 'diagnostics 15000 2 16384 o\n' >> "$STATE/limits"
printf '00000000-0000-4000-8000-000000000099 system\n' > "$STATE/diagnostic-job"
printf '{"status":"unavailable_or_oversize"}\n' > "$STATE/diagnostic-capture"
v2_finish_diagnostic && exit 246
v2_purge_diagnostics || exit 247
""")
        self.assertFalse(list((self.state/'spool').glob('*.diagnostics.*')))

    def test_combined_detail_budget_fails_closed_without_modifying_base(self):
        self.shell(r"""
printf '{"base":1}\n' > "$STATE/base"
printf '{"extra":2}\n' > "$STATE/extra"
cp "$STATE/base" "$STATE/original"
v2_extend_detail "$STATE/base" "$STATE/missing" 2 extra && exit 248
json_budget_bytes(){ printf 'invalid\n'; }
v2_extend_detail "$STATE/base" "$STATE/extra" 100 extra && exit 249
cmp "$STATE/base" "$STATE/original" || exit 250
test ! -e "$STATE/base.merge"
""")

    def test_slow_qdisc_budget_failure_never_publishes_measurement(self):
        self.shell(r"""
collect_qdiscs(){
 printf '{"qdiscs":[],"qdisc_status":"observed","qdisc_uptime_s":10}\n' > "$STATE/qdisc.json"
 printf '{"cake_tins":null,"cake_tins_uptime_s":10}\n' > "$STATE/cake-tins.json"
}
json_budget_bytes(){ return 1; }
v2_capture_slow sqm && exit 251
v2_capture_slow cake_tins && exit 252
test ! -e "$STATE/slow.result"
""")

    def test_saved_consent_blocks_private_send_after_session_opt_in(self):
        self.shell(r"""
remote_v2_diagnostics=1
printf 'diagnostics 15000 2 16384 o\n' >> "$STATE/limits"
v2_emit diagnostics 10000 null valid ',"detail":{"kind":"system","request_id":"00000000-0000-4000-8000-000000000099","snapshot":{"status":"unavailable_or_oversize"}}' || exit 253
now_ms=60000;v2_seal || exit 254
v2_check_private_send telemetry || exit 255
: > "$NICX_STATE/fixture-consent-off"
v2_check_private_send telemetry && exit 253
test "$(cat "$STATE/http.code")" = 0 || exit 254
test -s "$STATE/pending" || exit 255
cat "$STATE/response"
""")
        self.assertEqual(json.loads((self.state/'response').read_text()),{'error':'local_diagnostic_consent_changed'})
        self.shell(r"""
remote_v2_diagnostics=1
printf '00000000-0000-4000-8000-000000000099 system\n' > "$STATE/diagnostic-job"
printf '{"status":"unavailable_or_oversize"}\n' > "$STATE/diagnostic-capture"
v2_capture_diagnostic && exit 253
v2_finish_diagnostic && exit 254
v2_purge_diagnostics || exit 255
test ! -e "$STATE/pending"
""")
        self.assertFalse(list((self.state/'spool').glob('*.diagnostics.*')))

    def test_diagnostic_capture_is_bounded_and_revoked_consent_purges(self):
        self.shell(r"""
remote_v2_diagnostics=1
printf 'diagnostics 15000 2 16384 o\n' >> "$STATE/limits"
printf '00000000-0000-4000-8000-000000000099 system\n' > "$STATE/diagnostic-job"
collect_hardware_detail(){ printf '{"fixture":true}\n' > "$STATE/hardware.json"; }
v2_capture_diagnostic && v2_finish_diagnostic || exit 99
""")
        item=json.loads(next((self.state/'spool').glob('*')).read_text())
        self.assertEqual(item['detail']['request_id'],'00000000-0000-4000-8000-000000000099')
        self.assertEqual(item['detail']['snapshot'],{'fixture':True})
        self.shell(r"""
printf 'diagnostics 15000 2 16384 o\n' >> "$STATE/limits"
v2_now;now_ms=$((now_ms+15000));v2_seal || exit 100
v2_purge_diagnostics || exit 101
test ! -s "$STATE/pending" || exit 102
""")
        self.assertEqual(len(list((self.state/'spool').glob('*'))),0)

    def test_system_diagnostic_preserves_periodic_irq_baseline_and_cache(self):
        self.shell(r"""
remote_v2_diagnostics=1
printf '00000000-0000-4000-8000-000000000099 system\n' > "$STATE/diagnostic-job"
root="$STATE"
sample_irq(){
 printf 'CPU0 CPU1\n97: %s %s ce1\n' "$1" "$2" |
   awk -v state="$STATE/irq.previous" -v now="$3" -f "$LIB/irq-detail.awk" > "$STATE/irq.json" &&
   mv "$STATE/irq.previous.new" "$STATE/irq.previous"
}
sample_irq 100 200 10 || exit 225
cp "$STATE/irq.previous" "$STATE/expected-baseline"
printf 'periodic hardware\n' > "$STATE/hardware.json"
printf 'periodic steering\n' > "$STATE/steering.json"
collect_hardware_detail(){
 sample_irq 130 230 20 || return 1
 printf '{"hardware":%s,"conntrack_events":null,"hardware_uptime_s":20}\n' "$(cat "$STATE/irq.json")" > "$STATE/hardware.json"
 printf 'diagnostic steering\n' > "$STATE/steering.json"
 : > "$STATE/hardware.dirty"
}
v2_capture_diagnostic || exit 226
cmp -s "$STATE/expected-baseline" "$STATE/irq.previous" || exit 227
test "$(cat "$STATE/hardware.json")" = 'periodic hardware' || exit 228
test "$(cat "$STATE/steering.json")" = 'periodic steering' || exit 229
test ! -e "$STATE/hardware.dirty" && test ! -d "$STATE/diagnostic-system" || exit 230
sample_irq 150 250 30 || exit 231
""")
        diagnostic=json.loads((self.state/'diagnostic-capture').read_text())
        self.assertIsNone(diagnostic['hardware']['irq_window_s'])
        self.assertEqual(diagnostic['hardware']['irq_rows'][0]['delta'],[None,None])
        periodic=json.loads((self.state/'irq.json').read_text())
        self.assertEqual(periodic['irq_window_s'],20)
        self.assertEqual(periodic['irq_rows'][0]['delta'],[50,50])

    def test_interrupted_system_capture_directory_is_cleaned_on_restart(self):
        self.shell(r"""
mkdir "$STATE/diagnostic-system"
printf 'partial\n' > "$STATE/diagnostic-system/irq.previous.new"
printf 'private cache\n' > "$STATE/diagnostic-system/hardware.json"
""")
        self.shell('test ! -d "$STATE/diagnostic-system"')
        self.assertFalse((self.state/'diagnostic-system').exists())

    def test_core_budget_fallback_preserves_measurements(self):
        self.shell(r"""
# Force oversized optional details; preserve exact scalar values.
v2_emit_core cpu 20000 10000 valid ',"values":{"cpu_pct":25,"load1":1}' "\"detail\":{\"cpu\":\"$(printf '%05000d' 0)\"}" '"detail":{"detail_omitted":"byte_budget"}' || exit 232
v2_emit_core memory 20000 null valid ',"values":{"mem_total_kb":1000,"mem_available_kb":500}' "\"detail\":{\"cached_kb\":$(printf '%02000d' 0)}" '"detail":{"detail_omitted":"byte_budget"}' || exit 233
collect_network(){
 uptime=20
 printf '{"interfaces":[{"oversize":"%05000d"}],"rx_bytes_delta":123,"tx_bytes_delta":7,"elapsed_s":10,"uplinks":{"wan":{"ifindex":1,"rx_bytes_delta":"100","tx_bytes_delta":"5"},"usbwan":{"ifindex":2,"rx_bytes_delta":"23","tx_bytes_delta":"2"}},"uplink_elapsed_s":10}\n' 0 > "$STATE/network.json"
}
epoch=11111111-1111-4111-8111-111111111111
printf '1800000010 10000 "2027-01-15T08:00:10Z" %s 5000\n' "$epoch" > "$STATE/traffic.clock"
v2_clock_at(){
 clock_epoch=$epoch;clock_sync_ms=5000;clock_wall=1800000020
 observed_at='"2027-01-15T08:00:20Z"'
}
v2_capture traffic || exit 234
""")
        items={i['stream']:i for i in (json.loads(p.read_text()) for p in (self.state/'spool').glob('*'))}
        self.assertEqual(items['cpu']['values']['cpu_pct'],25)
        self.assertEqual(items['memory']['values']['mem_available_kb'],500)
        self.assertEqual(items['traffic']['values']['rx_bytes_delta'],'123')
        self.assertEqual(items['traffic']['detail']['uplinks']['wan']['rx_bytes_delta'],'100')
        self.assertEqual(items['traffic']['detail']['uplinks']['usbwan']['rx_bytes_delta'],'23')
        self.assertEqual(items['traffic']['detail']['clock_proof']['start_epoch'],'11111111-1111-4111-8111-111111111111')
        self.assertEqual(items['traffic']['interval_start_at'],'2027-01-15T08:00:10Z')
        for item in items.values():
            self.assertEqual(item['status'],'partial')
            self.assertEqual(item['detail']['detail_omitted'],'byte_budget')
        self.assertEqual(self.shell('v2_total_loss').strip(),'0')
        root=Path(__file__).resolve().parents[2]
        result=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
            "import {readFileSync} from 'node:fs';"
            "for(const i of JSON.parse(readFileSync(0,'utf8')))observationSchema.parse(i);"],
            input=json.dumps(list(items.values())),text=True,capture_output=True,cwd=root,timeout=20)
        self.assertEqual(result.returncode,0,result.stderr)

    def test_interrupted_qualcomm_capture_cleans_only_owned_raw_scratch(self):
        self.shell(r"""
mkdir -p "$STATE/diagnostic-system/qualcomm.fixture" "$STATE/qualcomm.rpc"
printf 'private raw input\n' > "$STATE/diagnostic-system/qualcomm.fixture/raw"
printf 'unrelated local rpc\n' > "$STATE/qualcomm.rpc/raw"
""")
        self.shell(r"""
test ! -e "$STATE/diagnostic-system" || exit 1
test -s "$STATE/qualcomm.rpc/raw" || exit 2
""")

    def test_diagnostic_capture_rechecks_consent_and_job_after_read(self):
        for action in ('touch "$STATE/fixture-consent-off"',
                       'printf "00000000-0000-4000-8000-000000000098 system\n" > "$STATE/diagnostic-job"'):
            self.shell(r"""
remote_v2_diagnostics=1
rm -f "$STATE/fixture-consent-off"
printf '00000000-0000-4000-8000-000000000099 system\n' > "$STATE/diagnostic-job"
v2_capture_system(){
 printf '{"status":"unavailable_or_oversize"}\n'
 """+action+r"""
}
v2_capture_diagnostic && exit 1
test ! -e "$STATE/diagnostic-capture" && test ! -e "$STATE/diagnostic-capture.new" || exit 2
""")

    def test_qualcomm_source_deadline_round_trips_actual_bounded_report(self):
        fixture=self.state/'fixture-edma/edma/stats'
        fixture.mkdir(parents=True)
        (fixture/'rx_ring_stats').write_text('rxfill[20]:alloc_failed = 0\nrxfill[20]:page_alloc_failed = 1\n')
        snapshot=json.loads(self.shell(r"""
. "$LIB/qualcomm-snapshot.sh"
tick=0
uptime_now(){ tick=$((tick+5));uptime=$tick; }
collect_qualcomm_snapshot edma "$STATE/fixture-edma"
"""))
        self.assertEqual(snapshot['sources']['rx_ring_stats']['status'],'observed')
        self.assertEqual(snapshot['sources']['tx_ring_stats']['status'],'deadline_exceeded')
        self.assertEqual(snapshot['sources']['err_stats']['rows'],[])
        root=Path(__file__).resolve().parents[2]
        item={'stream':'diagnostics','seq':1,'policy_revision':1,'source_ms':30000,
              'interval_start_ms':None,'observed_at':None,'status':'valid',
              'detail':{'kind':'edma','request_id':'11111111-1111-4111-8111-111111111111','snapshot':snapshot}}
        r=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';const i=JSON.parse(readFileSync(0,'utf8'));"
            "observationSchema.parse(i);observationSchema.parse({...i,detail:sanitizeCollectorDetail(i.stream,i.detail)});"],
            cwd=root,input=json.dumps(item),text=True,capture_output=True,timeout=20)
        self.assertEqual(r.returncode,0,r.stderr)

    def test_dense_qualcomm_capture_stays_bounded_through_spool_and_wire(self):
        fixture=self.state/'fixture-qualcomm'
        stats=fixture/'edma/stats'
        stats.mkdir(parents=True)
        maximum='18446744073709551615'
        for name,scope,fields in (
                ('rx_ring_stats','rxdesc',('src_port_inval','src_port_inval_type','src_port_inval_netdev')),
                ('tx_ring_stats','txcmpl',('invalid_buffer','errors','desc_with_more_bit','no_pending_desc'))):
            (stats/name).write_text(''.join(f'{scope}[{i}]:{field} = {maximum}\n' for i in range(64) for field in fields))
        (stats/'err_stats').write_text(''.join(f'{field} = {maximum}\n' for field in
            ('axi read error','axi write error','Rx descriptor fifo full','Rx buffer size error',
             'Tx SRAM full','Tx data length error','Tx timeout','Tx completion buffer full')))
        for name,sections in {
            'bm':[('BM SILENT_DROP:','port','4294967295'),('BM OVERFLOW_DROP:','port','4294967295'),('BM USED/REACT:','port','2047/511')],
            'parse':[('PARSE TPRX/IPRX:','port','4294967295/4294967295')],
            'port_rx':[('PORT RX/RX_DROP:','port','4294967295/4294967295'),('VPORT RX/RX_DROP:','port','4294967295/4294967295')],
            'vlan_rx':[('VLAN RX:','vsi','4294967295')],
            'l2_forward':[('L2 RX/RX_DROP:','vsi','4294967295/4294967295')],
            'vlan_tx':[('VLAN TX:','vsi','4294967295')],
            'port_tx':[('VPORT TX/TX_DROP:','port','4294967295/4294967295'),('PORT TX/TX_DROP:','port','4294967295/4294967295')],
            'qm':[('QUEUE TX/PEND/DROP:','queue','4294967295/8191/4294967295')]
        }.items():
            (fixture/name).write_text('\n'.join(label+' '+' '.join(f'{value}({idx}={i})' for i in range(64)) for label,idx,value in sections)+'\n')
        (fixture/'cpu_code').write_text('CPU CODE: '+' '.join(f'4294967295(cpucode:{i})' for i in range(256))+'\n')
        lib=self.state/'fixture-lib';lib.mkdir()
        for path in self.fixture.lib.iterdir():
            if path.name!='qualcomm-snapshot.sh':(lib/path.name).symlink_to(path)
        source=(self.fixture.lib/'qualcomm-snapshot.sh').read_text()
        (lib/'qualcomm-snapshot.sh').write_text(source.replace('/sys/kernel/debug/ppe',str(fixture)))
        self.fixture.lib=lib
        self.fixture.env['NICX_LIB']=str(lib)
        self.shell(r"""
remote_v2_diagnostics=1
printf 'diagnostics 15000 2 16384 o\n' >> "$STATE/limits"
for kind in ppe edma;do
 printf '00000000-0000-4000-8000-000000000099 %s\n' "$kind" > "$STATE/diagnostic-job"
 v2_capture_diagnostic && v2_finish_diagnostic || exit 1
done
test ! -e "$STATE/diagnostic-system" || exit 2
""")
        items=[json.loads(f.read_text()) for f in (self.state/'spool').glob('*.diagnostics.*')]
        self.assertEqual(len(items),2)
        for item in items:
            snapshot=item['detail']['snapshot']
            self.assertIn('sources',snapshot)
            self.assertTrue(any(s['rows'] for s in snapshot['sources'].values()))
        root=Path(__file__).resolve().parents[2]
        r=subprocess.run(['node','--import','tsx','--input-type=module','-e',
            "import {observationSchema} from './packages/shared/src/v2/wire.ts';"
            "import {jsonStorageBytes} from './packages/shared/src/index.ts';"
            "import {sanitizeCollectorDetail} from './packages/shared/src/v2/collector-detail.ts';"
            "import {readFileSync} from 'node:fs';for(const i of JSON.parse(readFileSync(0,'utf8'))){"
            "observationSchema.parse(i);const sanitized={...i,detail:sanitizeCollectorDetail(i.stream,i.detail)};"
            "observationSchema.parse(sanitized);if(jsonStorageBytes(sanitized)>16384)throw Error('size');}"],
            cwd=root,input=json.dumps(items),text=True,capture_output=True,timeout=20)
        self.assertEqual(r.returncode,0,r.stderr)

    def test_diagnostic_final_envelope_budget_returns_failure_marker(self):
        self.shell(r"""
remote_v2_diagnostics=1
printf 'diagnostics 15000 2 512 o\n' >> "$STATE/limits"
printf '00000000-0000-4000-8000-000000000099 system\n' > "$STATE/diagnostic-job"
printf '{"oversize":"%02000d"}\n' 0 > "$STATE/diagnostic-capture"
v2_finish_diagnostic || exit 235
""")
        item=json.loads(next((self.state/'spool').glob('*')).read_text())
        self.assertEqual(item['detail']['snapshot'],{'status':'unavailable_or_oversize'})
        self.assertEqual(item['detail']['request_id'],'00000000-0000-4000-8000-000000000099')

    def test_combined_details_handle_empty_objects_and_byte_budget(self):
        self.shell(r"""
printf '{}\n' > "$STATE/base"
printf '{"first":1}\n' > "$STATE/extra"
v2_extend_detail "$STATE/base" "$STATE/extra" 1000 first || exit 100
printf '{"second":2}\n' > "$STATE/extra"
v2_extend_detail "$STATE/base" "$STATE/extra" 1000 second || exit 101
printf '{"oversize":"%0500d"}\n' 0 > "$STATE/extra"
v2_extend_detail "$STATE/base" "$STATE/extra" 100 large || exit 102
""")
        self.assertEqual(json.loads((self.state/'base').read_text()),
                         {'first':1,'second':2,'large_omitted':'combined_byte_budget'})

    def test_state_budget_preserves_pinned_wan_and_reports_real_limits(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 103
now_ms=60000;v2_seal || exit 104
for i in 1 2 3 4 5 6 7 8;do
  v2_emit wifi 30000 null partial ',"detail":{"stations":[]}' || exit 105
done
dd if=/dev/zero of="$STATE/cache-fixture" bs=1024 count=256 2>/dev/null
whole_state_limit=0
total=$(du -sk "$STATE");total=${total%%[!0-9]*}
whole_state_limit=$((total*1024+262144-16384))
spool_ceiling=1572864
v2_state_budget || exit 106
while read -r name;do test -f "$STATE/spool/$name" || exit 107;done < "$STATE/selected"
v2_status "$STATE" || exit 108
""")
        status=json.loads((self.state/'status.json').read_text())
        self.assertEqual(status['protocol_version'],2)
        self.assertGreater(status['dropped_samples'],0)
        self.assertLessEqual(status['queue_bytes'],status['queue_limit_bytes'])
        self.assertGreaterEqual(status['state_bytes'],262144)
        self.assertLessEqual(status['state_bytes'],status['state_limit_bytes'])

    def test_policy_revision_survives_restart_and_does_not_rewrite_queue(self):
        self.shell(r"""
printf 'cpu 60000 10000 0\n' > "$STATE/policies"
v2_load_policy_revision || exit 100
test "$policy_revision" = 1 || exit 101
v2_emit cpu 10000 null partial ',"values":{"cpu_pct":null,"load1":1}' || exit 102
""")
        self.shell(r"""
printf 'cpu 60000 10000 0\n' > "$STATE/policies"
v2_load_policy_revision || exit 103
test "$policy_revision" = 1 || exit 104
printf 'cpu 60000 12000 5\n' > "$STATE/policies"
v2_load_policy_revision || exit 105
test "$policy_revision" = 2 || exit 106
v2_emit cpu 20000 null partial ',"values":{"cpu_pct":null,"load1":1}' || exit 107
""")
        items=sorted((json.loads(p.read_text()) for p in (self.state/'spool').glob('*')),key=lambda x:x['seq'])
        self.assertEqual([i['policy_revision'] for i in items],[1,2])


    def test_recovery_fence_preserves_observation_ids_and_limits_next_batch(self):
        self.shell(r'''
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 110
v2_emit cpu 10000 0 valid ',"values":{"cpu_pct":5,"load1":1}' || exit 111
v2_emit cpu 20000 10000 valid ',"values":{"cpu_pct":6,"load1":1}' || exit 112
now_ms=60000;v2_seal || exit 113
''')
        batch=json.loads((self.state/'pending').read_text())
        (self.state/'response').write_text(json.dumps({'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['boot_id'],'abandoned':True}))
        self.shell('v2_finish_recovery && exit 114; test -s "$STATE/pending"')
        (self.state/'response').write_text(json.dumps({'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],'abandoned':True}))
        self.shell('v2_finish_recovery || exit 115; test ! -e "$STATE/pending"')
        self.assertEqual(len(list((self.state/'spool').glob('*'))),3)
        self.assertEqual((self.state/'isolation-limit').read_text().strip(),'2')
        self.shell('now_ms=60000;v2_seal || exit 116')
        smaller=json.loads((self.state/'pending').read_text())
        self.assertNotEqual(smaller['batch_id'],batch['batch_id'])
        self.assertEqual(smaller['items'],batch['items'][:2])
        ack={'schema_version':2,'device_id':smaller['device_id'],'batch_id':smaller['batch_id'],'items':[{'stream':i['stream'],'seq':i['seq'],'status':'stored'} for i in smaller['items']]}
        (self.state/'response').write_text(json.dumps(ack))
        self.shell('v2_finish_recovery || exit 117')
        self.assertFalse((self.state/'isolation-limit').exists())
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)

    def test_recovery_quarantines_singleton_with_explicit_loss(self):
        self.shell(r'''
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 118
now_ms=60000;v2_seal || exit 119
''')
        original=(self.state/'pending').read_bytes()
        batch=json.loads(original)
        (self.state/'response').write_text(json.dumps({'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],'abandoned':True}))
        self.shell('v2_finish_recovery; test "$?" = 3')
        self.assertFalse((self.state/'pending').exists())
        self.assertEqual(len(list((self.state/'spool').glob('*'))),0)
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertIn(batch['batch_id'],(self.state/'quarantine-last').read_text())
        self.assertIn('.traffic.',(self.state/'quarantine-last').read_text())


    def test_registration_requires_fresh_challenge_before_confirm(self):
        result=self.shell(r'''
v2_now(){ now_ms=61000; }
v2_send(){
  case "$1" in
    registration-challenge)
      printf '{"challenge":"00000000-0000-4000-8000-000000000099"}\n' > "$STATE/response";;
    register)
      [ "$(jsonfilter -i "$2" -e '@.challenge')" = 00000000-0000-4000-8000-000000000099 ] || return 1
      [ "$(jsonfilter -i "$2" -e '@.uptime_ms')" = 61000 ] || return 1
      printf '{"schema_version":2,"active":true,"producer_key":"1"}\n' > "$STATE/response";;
    *)return 1;;
  esac
}
now_ms=60000;v2_register || exit 120
cat "$STATE/registered"
''')
        self.assertEqual(result.strip(),'1')


    def test_privacy_opt_out_reseals_only_non_private_observations(self):
        self.shell(r"""
printf 'logs 60000 100 2048 n\ncritical 15000 16 2048 c\ndiagnostics 15000 2 16384 o\n' >> "$STATE/limits"
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"7"}' || exit 130
v2_emit cpu 10000 0 valid ',"values":{"cpu_pct":5,"load1":1}' || exit 131
v2_emit logs 10000 null valid ',"detail":{"severity":4,"service":"fixture","message":"private log"}' || exit 132
v2_emit critical 10000 null valid ',"detail":{"severity":2,"service":"fixture","message":"private event"}' || exit 133
v2_emit diagnostics 10000 null valid ',"detail":{"kind":"system","request_id":"00000000-0000-4000-8000-000000000099","snapshot":{"fixture":true}}' || exit 134
now_ms=60000;v2_seal || exit 135
""")
        original=json.loads((self.state/'pending').read_text())
        self.assertEqual(len(original['items']),5)
        self.shell(r"""
printf 'logs 60000 100 2048 n\ncritical 15000 16 2048 c\ndiagnostics 15000 2 16384 o\n' >> "$STATE/limits"
v2_purge_streams logs || exit 136
test ! -e "$STATE/pending" || exit 137
now_ms=60000;v2_seal || exit 138
""")
        without_logs=json.loads((self.state/'pending').read_text())
        self.assertNotEqual(without_logs['batch_id'],original['batch_id'])
        self.assertEqual({i['stream'] for i in without_logs['items']},{'traffic','cpu','diagnostics'})
        self.shell(r"""
v2_purge_diagnostics || exit 139
now_ms=60000;v2_seal || exit 140
""")
        final=json.loads((self.state/'pending').read_text())
        self.assertNotEqual(final['batch_id'],without_logs['batch_id'])
        self.assertEqual(final['items'],[i for i in original['items'] if i['stream'] in ('traffic','cpu')])
        self.assertEqual(self.shell('v2_total_loss').strip(),'3')

    def test_interrupted_seal_keeps_all_records_unpinned(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 141
v2_emit cpu 10000 0 valid ',"values":{"cpu_pct":5,"load1":1}' || exit 142
mv(){ [ "$2" != "$STATE/pending" ] || kill -KILL "$$"; command mv "$@"; }
now_ms=60000;v2_seal
""",crash=True)
        self.assertFalse((self.state/'pending').exists())
        self.assertTrue((self.state/'selected').exists())
        self.assertEqual(len(list((self.state/'spool').glob('*'))),2)
        self.shell(r"""
test ! -e "$STATE/selected" || exit 143
test ! -e "$STATE/pending.new" || exit 144
now_ms=60000;v2_seal || exit 145
""")
        self.assertEqual({i['stream'] for i in json.loads((self.state/'pending').read_text())['items']},{'traffic','cpu'})

    def test_interrupted_ack_deletion_recovers_verified_receipt(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 146
v2_emit cpu 10000 0 valid ',"values":{"cpu_pct":5,"load1":1}' || exit 147
now_ms=60000;v2_seal || exit 148
""")
        original=(self.state/'pending').read_bytes()
        batch=json.loads(original)
        (self.state/'response').write_text(json.dumps({'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],'items':[{'stream':i['stream'],'seq':i['seq'],'status':'stored'} for i in batch['items']]}))
        self.shell(r"""
rm(){ case "$2" in "$STATE/spool/"*.cpu.*)kill -KILL "$$";;esac;command rm "$@"; }
v2_ack
""",crash=True)
        self.assertEqual((self.state/'pending').read_bytes(),original)
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        self.shell('test ! -e "$STATE/pending" && test ! -e "$STATE/ack-journal"')
        self.assertFalse((self.state/'pending').exists())
        self.assertEqual(list((self.state/'spool').glob('*')),[])


    def test_verified_receipt_restart_precedes_privacy_discard(self):
        self.shell(r"""
printf 'logs 60000 100 2048 n\n' >> "$STATE/limits"
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 201
v2_emit logs 10000 null valid ',"detail":{"severity":4,"service":"fixture","message":"fixture"}' || exit 202
now_ms=60000;v2_seal || exit 203
""")
        batch=json.loads((self.state/'pending').read_text())
        items=[dict(stream=i['stream'],seq=i['seq'],status='rejected',reason='traffic_overlap') if i['stream']=='traffic' else dict(stream=i['stream'],seq=i['seq'],status='stored') for i in batch['items']]
        (self.state/'response').write_text(json.dumps(dict(schema_version=2,device_id=batch['device_id'],batch_id=batch['batch_id'],items=items)))
        self.shell(r"""
rm(){
 case "$2" in "$STATE/spool/"*)kill -KILL $$;;esac
 command rm "$@"
}
v2_ack
""",crash=True)
        self.assertTrue((self.state/'ack-journal').exists())
        # No original transport response is needed to finish the journal.
        (self.state/'response').unlink()
        detail=json.loads(self.shell('v2_purge_streams logs && v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'traffic':[0,0,0,0,1,0]})
        self.assertFalse((self.state/'pending').exists())
        self.assertFalse((self.state/'ack-journal').exists())
        self.assertFalse(list((self.state/'spool').glob('*')))
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)

    def test_receipt_kill_before_journal_preserves_immutable_pending(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 201
now_ms=60000;v2_seal || exit 202
""")
        original=(self.state/'pending').read_bytes()
        batch=json.loads(original)
        item=batch['items'][0]
        (self.state/'response').write_text(json.dumps(dict(schema_version=2,device_id=batch['device_id'],batch_id=batch['batch_id'],items=[dict(stream=item['stream'],seq=item['seq'],status='stored')])))
        self.shell(r"""
mv(){ [ "$2" != "$STATE/ack-journal" ] || kill -KILL $$; command mv "$@"; }
v2_ack
""",crash=True)
        self.shell('test -s "$STATE/pending" && test ! -e "$STATE/ack-journal"')
        self.assertEqual((self.state/'pending').read_bytes(),original)
        self.shell('v2_ack || exit 203')

    def test_receipt_kill_at_journal_publication_recovers_without_response(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 201
now_ms=60000;v2_seal || exit 202
""")
        batch=json.loads((self.state/'pending').read_text())
        item=batch['items'][0]
        (self.state/'response').write_text(json.dumps(dict(schema_version=2,device_id=batch['device_id'],batch_id=batch['batch_id'],items=[dict(stream=item['stream'],seq=item['seq'],status='rejected',reason='traffic_overlap')])))
        self.shell(r"""
mv(){
 command mv "$@" || return 1
 [ "$2" != "$STATE/ack-journal" ] || kill -KILL $$
}
v2_ack
""",crash=True)
        (self.state/'response').unlink()
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'traffic':[0,0,0,0,1,0]})
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)
        self.assertFalse((self.state/'pending').exists())

    def test_receipt_kill_after_pending_removal_cleans_journal(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 201
now_ms=60000;v2_seal || exit 202
""")
        batch=json.loads((self.state/'pending').read_text())
        item=batch['items'][0]
        (self.state/'response').write_text(json.dumps(dict(schema_version=2,device_id=batch['device_id'],batch_id=batch['batch_id'],items=[dict(stream=item['stream'],seq=item['seq'],status='rejected',reason='traffic_overlap')])))
        self.shell(r"""
rm(){
 command rm "$@" || return 1
 [ "$*" != "-f $STATE/pending" ] || kill -KILL $$
}
v2_ack
""",crash=True)
        self.assertFalse((self.state/'pending').exists())
        self.assertTrue((self.state/'ack-journal').exists())
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'traffic':[0,0,0,0,1,0]})
        self.assertFalse((self.state/'ack-journal').exists())
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)

    def test_confirmed_private_singleton_fence_precedes_privacy_discard(self):
        self.shell(r"""
printf 'logs 60000 100 2048 n\n' >> "$STATE/limits"
v2_emit logs 10000 null valid ',"detail":{"severity":4,"service":"fixture","message":"fixture"}' || exit 201
now_ms=60000;v2_seal || exit 202
""")
        batch=json.loads((self.state/'pending').read_text())
        (self.state/'response').write_text(json.dumps(dict(schema_version=2,device_id=batch['device_id'],batch_id=batch['batch_id'],abandoned=True)))
        self.shell(r"""
rm(){ case "$2" in "$STATE/spool/"*)kill -KILL $$;;esac;command rm "$@"; }
v2_finish_recovery
""",crash=True)
        detail=json.loads(self.shell('v2_purge_streams logs && v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'logs':[0,0,0,0,0,1]})
        self.assertFalse((self.state/'pending').exists())
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)

    def test_known_capture_failure_resets_only_affected_baseline(self):
        detail=json.loads(self.shell(r"""
printf 'old\n' > "$STATE/network.previous"
printf 'old\n' > "$STATE/traffic.clock"
printf 'other\n' > "$STATE/cpu.previous"
v2_attempt_begin fast traffic || exit 201
collect_network(){ printf 'partial\n' > "$STATE/network.previous.new";return 1; }
v2_complete_fast traffic || exit 202
test ! -e "$STATE/network.previous" && test ! -e "$STATE/network.previous.new" &&
 test ! -e "$STATE/traffic.clock" && test -s "$STATE/cpu.previous" || exit 203
v2_coverage_read snapshot
"""))
        self.assertEqual(detail['coverage']['streams'],{'traffic':[0,1,0,0,0,0]})

    def test_invalid_slow_result_resets_affected_baseline(self):
        detail=json.loads(self.shell(r"""
printf 'partial\n' > "$STATE/stations.previous"
printf 'partial\n' > "$STATE/survey.previous.new"
printf 'other\n' > "$STATE/network.previous"
printf '12345\nnot-json\n' > "$STATE/slow.result"
v2_complete_slow wifi || exit 201
test ! -e "$STATE/stations.previous" && test ! -e "$STATE/survey.previous.new" &&
 test -s "$STATE/network.previous" || exit 202
v2_coverage_read snapshot
"""))
        self.assertEqual(detail['coverage']['streams'],{'wifi':[0,1,0,0,0,0]})

    def test_tail_accounting_reuses_fixed_cursor_file_allocation(self):
        output=self.shell(r"""
schedule_start_ms=0
awk '{print $1,($3*1000),($2*1000),0}' "$LIB/v2-streams.tsv" > "$STATE/policies"
v2_account_tails 3600000 || exit 201
du -sk "$STATE/schedule"
find "$STATE/schedule" -type f | wc -l
# Repeated reconciliation must not create any more files or ledger rows.
v2_account_tails 3600000 || exit 202
du -sk "$STATE/schedule"
find "$STATE/schedule" -type f | wc -l
wc -c < "$STATE/coverage.tsv"
""").splitlines()
        self.assertEqual(output[0],output[2])
        self.assertEqual(output[1],output[3])
        self.assertEqual(int(output[1]),17)
        self.assertLess(int(output[4]),4096)

    def test_interrupted_quarantine_is_idempotent_even_at_streak_limit(self):
        # Three distinct fenced singletons may be discarded; repeatedly
        # resuming the same last discard must not trigger a fourth strike.
        for n in range(1,4):
            self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 150
now_ms=60000;v2_seal || exit 151
""")
            batch=json.loads((self.state/'pending').read_text())
            (self.state/'response').write_text(json.dumps({'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],'abandoned':True}))
            if n==3:
                self.shell(r"""
rm(){ case "$2" in "$STATE/spool/"*.traffic.*)kill -KILL "$$";;esac;command rm "$@"; }
v2_finish_recovery
""",crash=True)
                self.assertEqual((self.state/'quarantine-last').read_text().split()[2:],['3','3'])
                self.assertTrue((self.state/'pending').exists())
                self.shell(r"""
rm(){ case "$2" in "$STATE/pending")kill -KILL "$$";;esac;command rm "$@"; }
v2_finish_recovery
""",crash=True)
                self.assertEqual((self.state/'quarantine-last').read_text().split()[2:],['3','3'])
                self.assertEqual(list((self.state/'spool').glob('*')),[])
            self.shell('v2_finish_recovery; test "$?" = 3')
            self.assertEqual(self.shell('v2_total_loss').strip(),str(n))
        # A genuinely different fourth poisoned batch is pinned for review.
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 152
now_ms=60000;v2_seal || exit 153
""")
        batch=json.loads((self.state/'pending').read_text())
        (self.state/'response').write_text(json.dumps({'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],'abandoned':True}))
        self.shell('v2_finish_recovery; test "$?" = 2')
        self.assertTrue((self.state/'pending').exists())
        self.assertEqual(self.shell('v2_total_loss').strip(),'3')

    def test_stale_transport_files_are_removed_on_restart(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 154
now_ms=60000;v2_seal || exit 155
printf 'test secret' > "$STATE/auth"
printf 'stale compressed body' > "$STATE/pending.gz"
printf 'stale receipt' > "$STATE/upload-response"
""")
        original=(self.state/'pending').read_bytes()
        self.shell('test ! -e "$STATE/auth" && test ! -e "$STATE/pending.gz" && test ! -e "$STATE/upload-response"')
        self.assertEqual((self.state/'pending').read_bytes(),original)


    def test_pinned_over_budget_does_not_double_count_new_eviction(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 156
now_ms=60000;v2_seal || exit 157
queue_limit=0
v2_emit wifi 10000 null partial ',"detail":{"stations":[]}' || v2_drop
test "$(v2_total_loss)" = 1 || exit 158
while read -r name;do test -f "$STATE/spool/$name" || exit 159;done < "$STATE/selected"
v2_trim(){ return 1; }
v2_emit wifi 20000 null partial ',"detail":{"stations":[]}' || v2_drop
test "$(v2_total_loss)" = 2 || exit 160
""")
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        self.assertTrue((self.state/'pending').exists())

    def test_interrupted_initial_identity_publication_recovers(self):
        self.shell(r"""
rm -f "$STATE/producer" "$STATE/sequence"
mv(){ [ "$2" != "$STATE/producer" ] || kill -KILL "$$"; command mv "$@"; }
v2_init
""",crash=True)
        self.assertFalse((self.state/'producer').exists())
        self.assertEqual((self.state/'sequence').read_text().strip(),'0')
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 161
""")
        self.assertEqual((self.state/'sequence').read_text().strip(),'1')
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)

    def test_failed_byte_budget_never_publishes_partial_record(self):
        self.shell(r"""
json_budget_bytes(){ return 1; }
if v2_emit wifi 10000 null partial ',"detail":{"stations":[]}' ;then exit 162;fi
""")
        self.assertEqual(list((self.state/'spool').glob('*')),[])

    def test_interrupted_privacy_purge_unpublishes_before_deletion(self):
        self.shell(r"""
printf 'logs 60000 100 2048 n\n' >> "$STATE/limits"
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 163
v2_emit logs 10000 null valid ',"detail":{"severity":4,"service":"fixture","message":"private"}' || exit 164
now_ms=60000;v2_seal || exit 165
""")
        original=json.loads((self.state/'pending').read_text())
        self.shell(r"""
rm(){ case "$2" in "$STATE/spool/"*.logs.*)kill -KILL "$$";;esac;command rm "$@"; }
v2_purge_streams logs
""",crash=True)
        self.assertFalse((self.state/'pending').exists())
        self.assertEqual(len(list((self.state/'spool').glob('*'))),2)
        self.assertTrue((self.state/'privacy-journal').exists())
        # Recovery must finish even if consent is re-enabled before restart.
        self.shell('now_ms=60000;v2_seal')
        self.assertFalse((self.state/'privacy-journal').exists())
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertEqual(json.loads((self.state/'pending').read_text())['items'],[i for i in original['items'] if i['stream']=='traffic'])

    def test_privacy_journal_recovers_before_ledger_commit(self):
        self.shell(r"""
printf 'logs 60000 100 2048 n\n' >> "$STATE/limits"
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 236
v2_emit logs 10000 null valid ',"detail":{"severity":4,"service":"fixture","message":"private"}' || exit 237
now_ms=60000;v2_seal || exit 238
v2_coverage_apply(){ kill -KILL $$; }
v2_purge_streams logs
""",crash=True)
        self.assertTrue((self.state/'privacy-journal').exists())
        self.assertFalse((self.state/'pending').exists())
        self.assertEqual(len(list((self.state/'spool').glob('*'))),2)
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        self.assertFalse((self.state/'privacy-journal').exists())

    def test_privacy_journal_preserves_unrelated_pending_body(self):
        self.shell(r"""
printf 'logs 60000 100 2048 n\n' >> "$STATE/limits"
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 239
now_ms=60000;v2_seal || exit 240
cp "$STATE/pending" "$STATE/expected-pending"
v2_emit logs 70000 null valid ',"detail":{"severity":4,"service":"fixture","message":"private"}' || exit 241
v2_purge_streams logs || exit 242
cmp -s "$STATE/expected-pending" "$STATE/pending" || exit 243
""")
        self.assertEqual(self.shell('v2_total_loss').strip(),'1')
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)

    def test_successor_scope_switch_cannot_reseal_predecessor_records(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 251
now_ms=60000;v2_seal || exit 252
old_producer=$(cat "$STATE/producer")
echo baseline > "$STATE/network.previous"
echo clock > "$STATE/traffic.clock"
device_id=00000000-0000-4000-8000-000000000099
v2_init || exit 253
test ! -e "$STATE/pending" && test ! -e "$STATE/network.previous" && test ! -e "$STATE/traffic.clock" || exit 254
test "$(cat "$STATE/producer")" != "$old_producer" && test "$(cat "$STATE/sequence")" = 0 || exit 255
v2_emit traffic 20000 10000 valid ',"values":{"rx_bytes_delta":"7","tx_bytes_delta":"0"}' || exit 251
now_ms=120000;v2_seal || exit 252
""")
        batch=json.loads((self.state/'pending').read_text())
        self.assertEqual(batch['device_id'],'00000000-0000-4000-8000-000000000099')
        self.assertEqual(len(batch['items']),1)
        self.assertEqual(batch['items'][0]['values']['rx_bytes_delta'],'7')

    def test_scope_cleanup_fails_closed(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 166
now_ms=60000;v2_seal || exit 167
endpoint=https://other.example.org
rm(){ return 1; }
v2_init && exit 168
grep -q '^https://fixture.example.org$' "$STATE/scope"
""")
        self.assertTrue((self.state/'pending').exists())



    def test_closed_tail_slots_are_counted_before_next_attempt(self):
        detail=json.loads(self.shell(r"""
schedule_start_ms=100000
printf 'wifi 120000 30000 0\nprocess_memory 120000 120000 0\n' > "$STATE/policies"
v2_account_tails 180000 || exit 201
v2_account_tails 180000 || exit 202
# wifi: initial eligible ordinal 3, current 6, missed 3,4,5.
# No attempt yet: it must still win slow-lane fairness.
v2_choose_slow 180000 && test "$slow_choice" = wifi || exit 203
v2_mark_attempt wifi 180000 6 120000 30000 0 || exit 204
v2_account_tails 240000 || exit 205
v2_mark_attempt wifi 240000 8 120000 30000 0 || exit 206
v2_account_tails 240000 || exit 207
v2_coverage_read snapshot
"""))
        self.assertEqual(detail['coverage']['streams'],{
            'wifi':[4,0,0,0,0,0],'process_memory':[2,0,0,0,0,0]})
        self.assertEqual(detail['skipped_slots'],6)
        self.assertEqual(detail['local_loss_count'],0)
        self.assertNotIn('traffic',detail['coverage']['streams'])

    def test_closed_tail_preserves_count_mode_and_pressure_deferral(self):
        detail=json.loads(self.shell(r"""
schedule_start_ms=0
printf 'process_memory 60000 120000 5\n' > "$STATE/policies"
# Synthetic 5/60 schedule exercises the count-mode ordinal arithmetic.
v2_mark_attempt process_memory 0 0 60000 120000 5 || exit 201
adaptive_active=1
v2_account_tails 12000 || exit 202
v2_choose_slow 12000 && exit 203
v2_account_tails 24000 || exit 204
v2_choose_slow 24000 && test "$slow_choice" = process_memory || exit 205
v2_mark_attempt process_memory 24000 2 60000 120000 5 || exit 206
v2_account_tails 60000 || exit 207
v2_coverage_read snapshot
"""))
        self.assertEqual(detail['coverage']['streams']['process_memory'],[3,0,0,0,0,0])

    def test_tail_gap_crash_before_ledger_commit(self):
        self.shell(r"""
schedule_start_ms=100000
printf 'wifi 120000 30000 0\n' > "$STATE/policies"
v2_coverage_apply(){ kill -KILL $$; }
v2_account_tails 180000
""",crash=True)
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'wifi':[3,0,0,0,0,0]})
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)

    def test_tail_gap_crash_after_ledger_commit(self):
        self.shell(r"""
schedule_start_ms=100000
printf 'wifi 120000 30000 0\n' > "$STATE/policies"
mv(){
 case "$2" in "$STATE/coverage.tsv")command mv "$@" || return 1;kill -KILL $$;;esac
 command mv "$@"
}
v2_account_tails 180000
""",crash=True)
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'wifi':[3,0,0,0,0,0]})
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)

    def test_tail_gap_crash_after_cursor_before_journal_cleanup(self):
        self.shell(r"""
schedule_start_ms=100000
printf 'wifi 120000 30000 0\n' > "$STATE/policies"
rm(){
 case "$*" in "-f $STATE/skip-journal")kill -KILL $$;;esac
 command rm "$@"
}
v2_account_tails 180000
""",crash=True)
        self.assertTrue((self.state/'schedule/wifi.last').exists())
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'wifi':[3,0,0,0,0,0]})
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)

    def test_fast_failure_crash_before_ledger_commit(self):
        self.shell(r"""
v2_attempt_begin fast traffic || exit 201
v2_capture(){ return 1; }
v2_coverage_apply(){ kill -KILL $$; }
v2_complete_fast traffic
""",crash=True)
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'traffic':[0,1,0,0,0,0]})
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)
        self.assertEqual(json.loads(self.shell('v2_attempt_uncertain_json fast')),['traffic'])

    def test_fast_failure_crash_after_ledger_commit(self):
        self.shell(r"""
v2_attempt_begin fast traffic || exit 201
v2_capture(){ return 1; }
rm(){
 case "$*" in "-f $STATE/failure-journal")kill -KILL $$;;esac
 command rm "$@"
}
v2_complete_fast traffic
""",crash=True)
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'traffic':[0,1,0,0,0,0]})
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)

    def test_fast_published_record_is_not_counted_as_failed_when_trim_fails(self):
        detail=json.loads(self.shell(r"""
v2_attempt_begin fast traffic || exit 201
v2_capture(){
 v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}'
}
v2_trim(){ return 1; }
v2_evict_plan(){ return 1; }
v2_complete_fast traffic && exit 202
test -s "$STATE/fast-attempt" || exit 203
v2_coverage_read snapshot
"""))
        self.assertEqual(detail['local_loss_count'],0)
        items=[json.loads(p.read_text()) for p in (self.state/'spool').glob('*')]
        self.assertEqual(len(items),1)
        self.assertEqual(items[0]['values']['rx_bytes_delta'],'5')
        self.assertEqual(json.loads(self.shell('v2_attempt_uncertain_json fast')),['traffic'])
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)

    def test_slow_published_record_is_not_counted_as_failed_when_cleanup_fails(self):
        detail=json.loads(self.shell(r"""
v2_slow_attempt_begin wifi || exit 201
printf '12345\n{"wifi":{"available":true,"radios":[]}}\n' > "$STATE/slow.result"
rm(){
 case "$*" in "-f $STATE/slow.result")return 1;;esac
 command rm "$@"
}
v2_complete_slow wifi && exit 202
test -s "$STATE/slow-attempt" || exit 203
v2_coverage_read snapshot
"""))
        self.assertEqual(detail['local_loss_count'],0)
        self.assertEqual(len(list((self.state/'spool').glob('*'))),1)
        self.assertEqual(json.loads(self.shell('v2_attempt_uncertain_json slow')),['wifi'])

    def test_health_record_eviction_is_reported_in_next_health_snapshot(self):
        detail=json.loads(self.shell(r"""
printf 'agent_health 120000 8 4096 k\n' >> "$STATE/limits"
v2_capture_slow agent_health && v2_finish_slow agent_health || exit 201
queue_limit=0;v2_trim || :
v2_capture_slow agent_health || exit 202
cat "$STATE/v2-health.json"
"""))
        self.assertEqual(detail['coverage']['streams'],{'agent_health':[0,0,1,0,0,0]})
        self.assertEqual(detail['local_loss_count'],1)

    def test_skipped_slot_journal_recovers_before_ledger_publication(self):
        self.shell(r"""
schedule_start_ms=100000
mv(){
 case "$2" in "$STATE/skip-journal")command mv "$@" || return 1;kill -KILL $$;;esac
 command mv "$@"
}
v2_mark_attempt wifi 180000 6 120000 30000 0
""",crash=True)
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'wifi':[3,0,0,0,0,0]})
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)
        self.assertFalse((self.state/'skip-journal').exists())

    def test_skipped_slot_journal_recovers_after_ledger_publication(self):
        self.shell(r"""
v2_mark_attempt wifi 90000 3 || exit 201
mv(){
 case "$2" in "$STATE/coverage.tsv")command mv "$@" || return 1;kill -KILL $$;;esac
 command mv "$@"
}
v2_mark_attempt wifi 180000 6
""",crash=True)
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'wifi':[2,0,0,0,0,0]})
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)

    def test_skipped_slot_failed_cursor_write_does_not_recount(self):
        self.shell(r"""
schedule_start_ms=100000
mv(){
 command mv "$@" || return 1
 case "$2" in "$STATE/coverage.tsv")mkdir "$STATE/schedule/wifi.last" || return 1;;esac
}
v2_mark_attempt wifi 180000 6 120000 30000 0 && exit 202
v2_mark_attempt wifi 180000 6 120000 30000 0 && exit 203
rmdir "$STATE/schedule/wifi.last"
""")
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'wifi':[3,0,0,0,0,0]})
        self.assertEqual(detail['local_loss_count'],0)
        self.assertFalse((self.state/'skip-journal').exists())

    def test_coverage_separates_streams_reasons_and_initial_slots(self):
        result=self.shell(r"""
schedule_start_ms=100000
v2_mark_attempt wifi 180000 6 120000 30000 0 || exit 170
v2_mark_attempt wifi 240000 8 120000 30000 0 || exit 171
v2_drop cpu || exit 172
v2_coverage_add traffic evicted 2 || exit 173
v2_coverage_add diagnostics privacy 1 || exit 174
printf 'logs 3\n' | v2_coverage_apply rejected 00000000-0000-4000-8000-000000000011 || exit 175
printf 'logs 3\n' | v2_coverage_apply rejected 00000000-0000-4000-8000-000000000011 || exit 176
v2_coverage_read snapshot
""")
        detail=json.loads(result)
        self.assertEqual(detail['skipped_slots'],4)
        self.assertEqual(detail['local_loss_count'],4)
        self.assertEqual(detail['server_rejected_count'],3)
        self.assertEqual(detail['coverage']['streams'],{
            'wifi':[4,0,0,0,0,0],'cpu':[0,1,0,0,0,0],
            'traffic':[0,0,2,0,0,0],'diagnostics':[0,0,0,1,0,0],
            'logs':[0,0,0,0,3,0]})
        self.assertEqual(json.loads(self.shell('v2_coverage_read snapshot')),detail)
        self.shell('endpoint=https://other.example.org;v2_init || exit 177')
        self.assertEqual(json.loads(self.shell('endpoint=https://other.example.org;v2_init;v2_coverage_read snapshot'))['coverage']['streams'],{})

    def test_agent_health_snapshot_stays_bounded_with_every_counter_saturated(self):
        detail=json.loads(self.shell(r"""
printf 'agent_health 120000 8 4096 k\n' >> "$STATE/limits"
for stream in cpu memory traffic pressure temperature connectivity wifi sqm cake_tins process_cpu process_memory conntrack routing services hardware filesystem agent_health structural logs critical diagnostics unknown;do
  printf '%s 999999999 999999999 999999999 999999999 999999999 999999999\n' "$stream"
done > "$STATE/coverage.tsv"
printf '12\n' > "$STATE/log-dropped"
v2_capture_slow agent_health && v2_finish_slow agent_health || exit 178
cat "$STATE/v2-health.json"
"""))
        self.assertEqual(len(detail['coverage']['streams']),22)
        self.assertEqual(detail['local_loss_count'],999999999)
        self.assertEqual(detail['reader_dropped_occurrences'],12)
        item=json.loads(next((self.state/'spool').glob('*')).read_text())
        self.assertEqual(item['detail'],detail)
        self.assertLess(len(json.dumps(item).encode()),4096)

    def test_rejected_ack_crash_does_not_add_rejection_twice(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 179
now_ms=60000;v2_seal || exit 180
""")
        batch=json.loads((self.state/'pending').read_text())
        (self.state/'response').write_text(json.dumps({'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],'items':[{'stream':'traffic','seq':batch['items'][0]['seq'],'status':'rejected','reason':'traffic_overlap'}]}))
        self.shell(r"""
rm(){ case "$2" in "$STATE/spool/"*.traffic.*)kill -KILL "$$";;esac;command rm "$@"; }
v2_ack
""",crash=True)
        detail=json.loads(self.shell('v2_coverage_read snapshot'))
        self.assertEqual(detail['server_rejected_count'],1)
        self.assertEqual(detail['local_loss_count'],0)
        self.assertEqual(detail['coverage']['streams']['traffic'],[0,0,0,0,1,0])

    def test_interrupted_quarantine_before_coverage_journal_preserves_attribution(self):
        self.shell(r"""
v2_emit traffic 10000 0 valid ',"values":{"rx_bytes_delta":"5","tx_bytes_delta":"0"}' || exit 181
now_ms=60000;v2_seal || exit 182
""")
        batch=json.loads((self.state/'pending').read_text())
        (self.state/'response').write_text(json.dumps({'schema_version':2,'device_id':batch['device_id'],'batch_id':batch['batch_id'],'abandoned':True}))
        self.shell(r"""
mv(){ [ "$2" != "$STATE/coverage.tsv" ] || kill -KILL "$$"; command mv "$@"; }
v2_finish_recovery
""",crash=True)
        detail=json.loads(self.shell('v2_finish_recovery; test "$?" = 3 && v2_coverage_read snapshot'))
        self.assertEqual(detail['coverage']['streams'],{'traffic':[0,0,0,0,0,1]})
        self.assertEqual(detail['local_loss_count'],1)

    def test_coverage_invalid_update_leaves_prior_snapshot_unchanged(self):
        self.shell('v2_coverage_add cpu failed 2')
        original=(self.state/'coverage.tsv').read_bytes()
        self.shell('v2_coverage_add arbitrary_name failed 2 && exit 183; v2_coverage_add cpu failed -1 && exit 184; true')
        self.assertEqual((self.state/'coverage.tsv').read_bytes(),original)


    def test_v2_agent_keeps_independent_uplink_interval_without_combined_bytes(self):
        self.shell(r"""
collect_network(){
 uptime=20
 printf '%s\n' '{"interfaces":[],"rx_bytes_delta":null,"tx_bytes_delta":null,"elapsed_s":null,"uplinks":{"wan":{"ifindex":1,"rx_bytes_delta":"123","tx_bytes_delta":"7"}},"uplink_elapsed_s":10}' > "$STATE/network.json"
}
V2_CLOCK_PROOF="$STATE/no-clock-proof"
v2_capture traffic || exit 185
""")
        item=json.loads(next((self.state/'spool').glob('*')).read_text())
        self.assertEqual(item['values'],{'rx_bytes_delta':None,'tx_bytes_delta':None})
        self.assertEqual(item['interval_start_ms'],10000)
        self.assertEqual(item['source_ms'],20000)
        self.assertEqual(item['status'],'partial')
        self.assertEqual(item['detail']['uplinks']['wan']['rx_bytes_delta'],'123')
        self.assertIsNone(item['observed_at'])


    def test_clock_proof_requires_fresh_same_boot_consistent_capture(self):
        self.shell(r"""
V2_CLOCK_PROOF="$STATE/clock-fixture"
epoch=11111111-1111-4111-8111-111111111111
uptime_now(){ uptime=100; }
date(){ printf '%s\n' '1800000100 2027-01-15T08:01:40Z'; }
printf '%s %s 90000 1800000090\n' "$boot_id" "$epoch" > "$V2_CLOCK_PROOF"
v2_clock_at 100000
test "$clock_synced" = true && test "$clock_epoch" = "$epoch" || exit 190
v2_clock_at 98000;test "$clock_synced" = false || exit 191
printf 'other %s 90000 1800000090\n' "$epoch" > "$V2_CLOCK_PROOF"
v2_clock_at 100000;test "$clock_synced" = false || exit 192
printf '%s %s 101000 1800000101\n' "$boot_id" "$epoch" > "$V2_CLOCK_PROOF"
v2_clock_at 100000;test "$clock_synced" = false || exit 193
printf '%s %s 90000 1800000000\n' "$boot_id" "$epoch" > "$V2_CLOCK_PROOF"
v2_clock_at 100000;test "$clock_synced" = false || exit 194
printf '%s %s 90000 1800000090\n' "$boot_id" "$epoch" > "$V2_CLOCK_PROOF"
uptime_now(){ uptime=1900; }
v2_clock_at 1900000;test "$clock_synced" = false || exit 195
uptime_now(){ uptime=100; }
date(){ rm -f "$V2_CLOCK_PROOF";printf '%s\n' '1800000100 2027-01-15T08:01:40Z'; }
v2_clock_at 100000;test "$clock_synced" = false || exit 196
""")

    def test_traffic_clock_epoch_changes_keep_bytes_but_clear_calendar_endpoints(self):
        self.shell(r"""
capture_time=20
epoch=11111111-1111-4111-8111-111111111111
collect_network(){
 uptime=$capture_time
 printf '%s\n' '{"interfaces":[],"rx_bytes_delta":123,"tx_bytes_delta":7,"elapsed_s":10}' > "$STATE/network.json"
}
v2_clock_at(){
 clock_epoch=$epoch;clock_sync_ms=0;clock_wall=$((1800000000+capture_time))
 observed_at="\"2027-01-15T08:00:${capture_time}Z\""
}
v2_capture traffic || exit 197
capture_time=30;v2_capture traffic || exit 198
epoch=33333333-3333-4333-8333-333333333333
capture_time=40;v2_capture traffic || exit 199
capture_time=50;v2_capture traffic || exit 200
""")
        items=sorted((json.loads(p.read_text()) for p in (self.state/'spool').glob('*')),key=lambda i:i['seq'])
        self.assertEqual([i['values']['rx_bytes_delta'] for i in items],['123']*4)
        self.assertEqual([i['observed_at'] is not None for i in items],[False,True,False,True])
        self.assertEqual([i['detail']['clock_proof'] is not None for i in items],[False,True,False,True])
        self.assertEqual(items[1]['detail']['clock_proof']['start_epoch'],'11111111-1111-4111-8111-111111111111')
        self.assertEqual(items[3]['detail']['clock_proof']['end_epoch'],'33333333-3333-4333-8333-333333333333')

if __name__=='__main__':
    unittest.main()
