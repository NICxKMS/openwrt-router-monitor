import os
import pathlib
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
from historical_collectors import materialize_library

class AgentSafety(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._historical = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls._historical.cleanup)
        cls.lib = materialize_library(ROOT, pathlib.Path(cls._historical.name) / 'library')

    def shell(self, body, state):
        self.assertTrue((self.lib/'common.sh').exists(), 'agent not implemented')
        env = dict(os.environ, NICX_STATE=state, NICX_LIB=str(self.lib))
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
timeout(){ case "$2" in du)return 124;;esac;command timeout "$@"; }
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

    def test_bulk_queue_maintenance_fails_closed_on_timeout_or_output_limit(self):
        for fault in ('du_timeout','planner_timeout','du_oversize','planner_oversize'):
            with self.subTest(fault=fault), tempfile.TemporaryDirectory() as d:
                queue=pathlib.Path(d,'queue');queue.mkdir()
                for i in range(1,12):
                    (queue/f'{i:010}.s').write_bytes(b'x'*4096)
                r=self.shell(r"""
init_state
initial=$(queue_bytes);queue_limit=$((initial-5*4096))
fault="""+fault+r"""
timeout() {
    case "$fault:$2:$3" in
        du_timeout:du:-ak|planner_timeout:awk:*)return 124;;
        du_oversize:du:-ak|planner_oversize:awk:*)command dd if=/dev/zero bs=1024 count=256 2>/dev/null;return $?;;
    esac
    command timeout "$@"
}
if finish_queue_maintenance;then exit 41;fi
test "$queue_maintenance_failed" = 1 || exit 42
test ! -e "$STATE/queue-sizes" && test ! -e "$STATE/queue-evict" || exit 43
cat "$STATE/dropped"
""",d)
                self.assertEqual(r.returncode,0,r.stderr)
                self.assertEqual(r.stdout.strip(),'1')
                self.assertEqual(len(list(queue.iterdir())),10)

    def test_json_budget_timeout_is_not_a_valid_size(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell(r"""
init_state;echo '{"detail":{}}' > "$STATE/item"
timeout(){ case "$2" in awk)return 124;;esac;command timeout "$@"; }
if json_budget_bytes "$STATE/item" 1;then exit 41;fi
unset -f timeout
json_budget_bytes "$STATE/item" 1 || exit 42
""",d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertGreater(int(r.stdout.strip()),0)

    def test_empty_queue_returns_without_starting_selector(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell(r"""
: > "$STATE/jshn.sh";export NICX_JSHN="$STATE/jshn.sh" NICX_AGENT_LIBRARY_ONLY=1
. "$NICX_LIB/agent.sh";init_state
timeout(){ case "$*" in *batch-select.awk*)echo invoked > "$STATE/selector-invoked";;esac;command timeout "$@"; }
if seal_batch;then exit 41;fi
test ! -e "$STATE/selector-invoked" && test ! -e "$STATE/pending.new" && test ! -e "$STATE/pending" || exit 42
""",d)
            self.assertEqual(r.returncode,0,r.stderr)

    def test_queue_retention_is_distinct_from_maintenance(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell(r"""
init_state; echo '{}' > "$STATE/item"
timeout(){ case "$2" in du)return 124;;esac;command timeout "$@"; }
enqueue s "$STATE/item" || exit 41
test "$queue_maintenance_failed" = 1 || exit 42
test -s "$STATE/queue/0000000001.s" || exit 43
if enqueue s "$STATE/item";then exit 44;fi
test ! -e "$STATE/queue/0000000002.s" || exit 45
unset -f timeout
enqueue s "$STATE/item" || exit 46
test "$queue_maintenance_failed" = 0 || exit 47
test -s "$STATE/queue/0000000002.s" || exit 48
cat "$STATE/dropped"
""",d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(r.stdout.strip(),'1')

    def test_queue_evicted_record_is_not_retained(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell(r"""
init_state; echo '{}' > "$STATE/item"
trim_queue(){ rm -f "$target";add_drop 1;return 0; }
if enqueue s "$STATE/item";then exit 41;fi
test "$queue_maintenance_failed" = 0 || exit 42
cat "$STATE/dropped"
""",d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(r.stdout.strip(),'1')

    def test_legacy_snapshot_guard_reports_ambiguous_lock_without_reaping(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell(r"""
init_state; mkdir "$STATE/snapshot.lock"
(snapshot_guard);test "$?" = 2 || exit 41
echo $$ > "$STATE/snapshot.lock/pid"
(snapshot_guard);test "$?" = 2 || exit 42
echo 999999999 > "$STATE/snapshot.lock/pid"
(snapshot_guard);test "$?" = 2 || exit 43
test -f "$STATE/snapshot.lock/pid" || exit 44
# Simulate quiescent volatile-state reset, not a live recovery action.
rm -f "$STATE/snapshot.lock/pid";rmdir "$STATE/snapshot.lock"
(snapshot_guard) || exit 45
""",d)
            self.assertEqual(r.returncode,0,r.stderr)

    def test_scope_startup_waits_for_publisher_with_bounded_retry(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell(r"""
: > "$STATE/jshn.sh";export NICX_JSHN="$STATE/jshn.sh" NICX_AGENT_LIBRARY_ONLY=1
. "$NICX_LIB/agent.sh";init_state
tries=0
bind_state_scope(){ tries=$((tries+1));if [ "$tries" -lt 3 ];then return 2;fi;return 0; }
sleep(){ :; }
wait_for_state_scope || exit 41
test "$tries" = 3 || exit 42
tries=0
bind_state_scope(){ tries=$((tries+1));return 2; }
wait_for_state_scope;test "$?" = 2 || exit 43
test "$tries" = 15 || exit 44
""",d)
            self.assertEqual(r.returncode,0,r.stderr)

    def test_unbound_startup_cleanup_leaves_prior_scope_state_intact(self):
        with tempfile.TemporaryDirectory() as d:
            r=self.shell(r"""
: > "$STATE/jshn.sh";export NICX_JSHN="$STATE/jshn.sh" NICX_AGENT_LIBRARY_ONLY=1
. "$NICX_LIB/agent.sh";init_state
mkdir "$STATE/lock";echo $$ > "$STATE/lock/pid"
echo '{}' > "$STATE/snapshot-status.json"
echo private > "$STATE/auth"
terminate_children(){ :; }
snapshot_mark(){ echo corrupted > "$STATE/snapshot-status.json"; }
pending_snapshot_id(){ echo old; }
scope_bound=0;cleanup
test ! -d "$STATE/lock" || exit 41
test -f "$STATE/auth" || exit 42
cat "$STATE/snapshot-status.json"
""",d)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(r.stdout.strip(),'{}')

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
