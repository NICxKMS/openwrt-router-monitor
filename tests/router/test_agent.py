import os
import pathlib
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
LIB = ROOT / 'openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry'

class AgentSafety(unittest.TestCase):
    def shell(self, body, state):
        self.assertTrue((LIB/'common.sh').exists(), 'agent not implemented')
        env = dict(os.environ, NICX_STATE=state, NICX_LIB=str(LIB))
        return subprocess.run(([os.environ['NICX_BUSYBOX'], 'ash'] if os.environ.get('NICX_BUSYBOX') else ['sh']) + ['-c', '. "$NICX_LIB/common.sh"; ' + body], env=env, text=True, capture_output=True)

    def test_upload_cadence_respects_batch_capacity_and_retry(self):
        with tempfile.TemporaryDirectory() as d:
            stub=pathlib.Path(d,'jshn.sh');stub.touch()
            body= r"""
export NICX_JSHN="$STATE/jshn.sh" NICX_AGENT_LIBRARY_ONLY=1
. "$NICX_LIB/agent.sh";init_state
sample_interval=10;upload_interval=60;upload_wait;echo "$scheduled_upload_interval"
sample_interval=5;upload_interval=900;upload_wait;echo "$scheduled_upload_interval"
sample_interval=300;upload_interval=900;upload_wait;echo "$scheduled_upload_interval"
last_success=100.5;retry_delay=0;upload_pid=''
for i in 1 2 3 4 5 6 7 8 9;do echo '{}' > "$STATE/queue/$i.s";done
backlog_upload_due 120 && echo yes || echo no
echo '{}' > "$STATE/queue/10.s"
backlog_upload_due 115 && echo yes || echo no
backlog_upload_due 116 && echo yes || echo no
retry_delay=5;backlog_upload_due 125 && echo yes || echo no
retry_delay=0;echo '{}' > "$STATE/pending"
backlog_upload_due 125 && echo yes || echo no
"""
            r=self.shell(body,d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(r.stdout.splitlines(),['60','50','900','no','no','yes','no','no'])

    def test_inventory_is_retried_until_acknowledged(self):
        with tempfile.TemporaryDirectory() as d:
            pathlib.Path(d,'jshn.sh').touch()
            body=r"""
export NICX_JSHN="$STATE/jshn.sh" NICX_AGENT_LIBRARY_ONLY=1
. "$NICX_LIB/agent.sh";init_state
device_id=11111111-1111-4111-8111-111111111111
boot_id=22222222-2222-4222-8222-222222222222
echo '{"model":"router"}' > "$STATE/inventory.json"
echo '{}' > "$STATE/queue/1.s";seal_batch || exit 10
cat "$STATE/pending";echo;seal_batch || exit 11;cat "$STATE/pending";echo
# Stub only JSON response handling: the actual seal and acknowledgment logic runs.
pending_snapshot_id() { :; }
parse_json() { :; }
json_get_var() { accepted=true; }
apply_remote_config() { :; }
echo '0 200' > "$STATE/upload.done";echo '{}' > "$STATE/response"
finish_upload || exit 12
echo '{}' > "$STATE/queue/2.s";seal_batch || exit 13
cat "$STATE/pending"
"""
            r=self.shell(body,d)
            self.assertEqual(r.returncode,0,r.stderr)
            import json
            decoder=json.JSONDecoder()
            remaining=r.stdout.strip()
            batches=[]
            while remaining:
                value,end=decoder.raw_decode(remaining)
                batches.append(value);remaining=remaining[end:].strip()
            self.assertEqual(len(batches),3)
            self.assertEqual(batches[0],batches[1])
            self.assertEqual(batches[0]['inventory'],{'model':'router'})
            self.assertNotIn('inventory',batches[2])

    def test_invalid_endpoint_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            for endpoint in ['http://example.org', 'https://example.org/evil', 'https://example.org@evil.test', 'https://example.org;touch /tmp/pwn', 'https://localhost', 'https://127.0.0.1']:
                r=self.shell('endpoint='+repr(endpoint)+'; valid_endpoint "$endpoint"', d)
                self.assertNotEqual(r.returncode,0,endpoint)
            self.assertEqual(self.shell('valid_endpoint https://router.example.workers.dev',d).returncode,0)

    def test_queue_bounds_and_priority(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell('init_state; queue_limit=8192; printf "%04000d" 1 > "$STATE/item"; enqueue s "$STATE/item"; enqueue c "$STATE/item"; enqueue l "$STATE/item"; find "$STATE/queue" -type f; cat "$STATE/dropped"',d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertIn('.c',r.stdout)
            self.assertNotIn('.l',r.stdout)
            retained=list(pathlib.Path(d,'queue').glob('*'))
            # tmpfs and disk filesystems charge directory blocks differently.
            # Verify exact accounting against retained entries, not a fixed eviction count.
            dropped=int(r.stdout.splitlines()[-1])
            self.assertGreaterEqual(dropped,1)
            self.assertEqual(dropped,3-len(retained))
            size=sum(p.stat().st_size for p in retained)
            self.assertLessEqual(size,8192)

    def test_pressure_eviction_preserves_priority_and_measured_allocation(self):
        with tempfile.TemporaryDirectory() as d:
            queue=pathlib.Path(d,'queue');queue.mkdir()
            for suffix in ('l','s','c'):
                for i in range(1,21):
                    (queue/f'{i:010}.{suffix}').write_bytes(b'x'*4096)
            r=self.shell(r"""
init_state
initial=$(queue_bytes);queue_limit=$((initial-25*4096))
trim_queue || exit 41
test "$bytes" -le "$queue_limit" || exit 42
cat "$STATE/dropped"
""",d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(int(r.stdout.strip()),25)
            self.assertEqual(len(list(queue.glob('*.l'))),0)
            self.assertEqual([p.name for p in sorted(queue.glob('*.s'))],[f'{i:010}.s' for i in range(6,21)])
            self.assertEqual(len(list(queue.glob('*.c'))),20)
            self.assertFalse(pathlib.Path(d,'queue-sizes').exists())
            self.assertFalse(pathlib.Path(d,'queue-evict').exists())

    def test_queue_measurement_failure_does_not_evict_or_report_zero(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell(r"""
init_state;echo '{}' > "$STATE/queue/0000000001.s"
du(){ return 1; }
if queue_bytes;then exit 41;fi
if trim_queue;then exit 42;fi
test "$bytes" = "$queue_limit" || exit 43
test -s "$STATE/queue/0000000001.s" || exit 44
cat "$STATE/dropped"
""",d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(r.stdout.strip(),'0')
    def test_queue_reports_when_incoming_sample_is_evicted(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell(r"""
init_state
printf '%04000d' 1 > "$STATE/item"
enqueue c "$STATE/item" || exit 40
queue_limit=$(queue_bytes)
enqueue s "$STATE/item" && exit 41
test -f "$STATE/queue/0000000001.c" || exit 42
test ! -e "$STATE/queue/0000000002.s" || exit 43
cat "$STATE/dropped"
""",d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(r.stdout.strip(),'1')

    def test_bulk_eviction_keeps_priority_and_counts_actual_removals(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell(r"""
init_state
for n in 1 2 3 4;do printf '%04000d' 1 > "$STATE/queue/000000000$n.l";done
printf '%04000d' 1 > "$STATE/queue/0000000005.c"
# Keep exactly enough allocated space for the critical record and directory.
allocated=0
for f in "$STATE/queue/"*.l;do allocated=$((allocated+$(stat -c '%b' "$f")*512));done
queue_limit=$(( $(queue_bytes)-allocated ))
queue_bytes(){
    echo x >> "$STATE/du-calls"
    command du -sk "$STATE/queue" | awk '{print $1*1024}'
}
trim_queue || exit 40
test -f "$STATE/queue/0000000005.c" || exit 41
test "$(wc -l < "$STATE/du-calls")" -le 3 || exit 42
cat "$STATE/dropped";ls "$STATE/queue"
""",d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(r.stdout.splitlines(),['4','0000000005.c'])

    def test_credentials_never_curl_command_line(self):
        with tempfile.TemporaryDirectory() as d:
            cred=pathlib.Path(d,'credential');cred.write_text('a'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o600)
            r=self.shell('init_state; endpoint=https://fixture.workers.dev; device_id=11111111-1111-4111-8111-111111111111; credential="$STATE/credential"; make_curl_config "$STATE/auth"; cat "$STATE/auth"',d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertIn('Authorization: Bearer '+ 'a'*64,r.stdout)
            self.assertEqual(pathlib.Path(d,'auth').stat().st_mode & 0o777,0o600)

    def test_overbroad_credentials_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            cred=pathlib.Path(d,'credential');cred.write_text('b'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o644)
            r=self.shell('init_state; endpoint=https://fixture.workers.dev; device_id=11111111-1111-4111-8111-111111111111; credential="$STATE/credential"; make_curl_config "$STATE/auth"',d)
            self.assertNotEqual(r.returncode,0)

if __name__=='__main__':unittest.main()
