#!/usr/bin/env python3
"""Real PostgreSQL V2 lock races; creates and destroys its own socket-only cluster.

Run with NICX_PG_BIN=/path/to/postgresql/bin and optionally NICX_PG_SHARE.
Never accepts a database URL or connects to a deployed database.
"""
import json
from datetime import datetime, timedelta
import os
from pathlib import Path
import select
import subprocess
import tempfile
import time
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = ('runtime', 'billing', 'live', 'history', 'control', 'ingest', 'reclaim')

def uid():
    return str(uuid.uuid4())

def literal(value):
    return "'" + str(value).replace("'", "''") + "'"

def rpc(name, *args):
    return 'select monitor_v2.' + name + '(' + ','.join(literal(x) for x in args) + ')'

class PostgreSQLRaces(unittest.TestCase):
    schema_dir = ROOT / "v2/schema"
    @classmethod
    def setUpClass(cls):
        path = os.environ.get('NICX_PG_BIN')
        if not path:
            raise RuntimeError('Set NICX_PG_BIN to native PostgreSQL binaries (not PGlite).')
        cls.bin = Path(path).resolve()
        cls.env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
        cls.tmp = tempfile.TemporaryDirectory(prefix='nicx-pgrace-')
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.sock = Path(cls.tmp.name)
        cls.data = cls.sock / 'data'
        init = [str(cls.bin / 'initdb'), '-D', str(cls.data), '--no-locale',
                '--encoding=UTF8', '--auth-local=trust', '--auth-host=reject',
                '-U', 'nicx_fixture']
        if os.environ.get('NICX_PG_SHARE'):
            init += ['-L', os.environ['NICX_PG_SHARE']]
        subprocess.run(init, env=cls.env, check=True, capture_output=True, timeout=60)
        cls.control('start', '-l', str(cls.sock / 'server.log'),
                    '-o', f"-k {cls.sock} -h '' -p 55439")
        cls.addClassCleanup(cls.control, 'stop', '-m', 'immediate')
        cls.command = [str(cls.bin / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
                       '-h', str(cls.sock), '-p', '55439', '-U', 'nicx_fixture', '-d', 'postgres']
        cls.sql("create role anon;create role authenticated;create role service_role bypassrls;"
                "create schema auth;create table auth.users(id uuid primary key);"
                "create function auth.uid() returns uuid language sql stable as "
                "$$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;"
                "grant usage on schema auth to authenticated;"
                "grant execute on function auth.uid() to authenticated;", role=False)
        for name in SCHEMA:
            subprocess.run(cls.command + ['-f', str(cls.schema_dir / f'compact-{name}.sql')],
                           env=cls.env, check=True, capture_output=True, timeout=30)
        print('Native server:', cls.sql('select version()', role=False), flush=True)

    @classmethod
    def control(cls, action, *args):
        result = subprocess.run([str(cls.bin / 'pg_ctl'), '-D', str(cls.data),
                                 '-w', action, *args], env=cls.env,
                                capture_output=True, text=True, timeout=60)
        if result.returncode:
            raise RuntimeError(result.stdout + result.stderr)

    @classmethod
    def sql(cls, query, role=True, error=None):
        query = ('set role service_role;' if role else '') + query
        result = subprocess.run(cls.command + ['-c', query], env=cls.env,
                                capture_output=True, text=True, timeout=15)
        if error is not None:
            if not result.returncode or error not in result.stderr:
                raise AssertionError((query, result.returncode, result.stdout, result.stderr))
        elif result.returncode:
            raise AssertionError((query, result.stderr))
        return result.stdout.strip()

    def setUp(self):
        self.owner, self.device, self.boot, self.producer = [uid() for _ in range(4)]
        self.token = (uuid.uuid4().hex + uuid.uuid4().hex)
        self.sql(f"insert into auth.users values({literal(self.owner)});"
                 f"insert into monitor_v2.devices values({literal(self.device)},{literal(self.owner)},'fixture');"
                 f"insert into monitor_v2.credentials(device_id,token_hash) values({literal(self.device)},{literal(self.token)})", role=False)
        ch = self.prepare()
        self.confirm(ch)

    def prepare_query(self, boot=None, producer=None, token=None):
        return rpc('prepare_registration', token or self.token, self.device,
                   boot or self.boot, producer or self.producer, 60000)

    def prepare(self, boot=None, producer=None, token=None):
        return json.loads(self.sql(self.prepare_query(boot, producer, token)))['challenge']

    def confirm_query(self, challenge, boot=None, producer=None, token=None):
        return rpc('confirm_registration', token or self.token, self.device,
                   boot or self.boot, producer or self.producer, 61000, challenge)

    def confirm(self, challenge, boot=None, producer=None, token=None):
        return json.loads(self.sql(self.confirm_query(challenge, boot, producer, token)))

    def test_legacy_cutover_preserves_source_precision_without_billing_replay(self):
        # Synthetic rows with the V1 bandwidth schema's column semantics.
        # The archive is rehearsal-only, not an installed V2 table or a
        # private production migration. No legacy token is made active.
        d=literal(self.device); owner=literal(self.owner)
        cut="2026-11-01 00:00:00+00"
        self.sql(f"""
        create temporary table legacy_bucket(device_id uuid,bucket timestamptz,
          role text,interface_name text,rx_bytes numeric,tx_bytes numeric,
          coverage_s double precision,uncertain_intervals bigint,
          primary key(device_id,bucket,role,interface_name));
        insert into legacy_bucket values
          ({d},'2026-10-31 23:45:00+00','wan','eth0',123,7,300,1),
          ({d},'2026-10-31 23:30:00+00','usbwan','usb0',null,0,null,0);
        create temporary table legacy_day(device_id uuid,day date,
          interface_name text,role text,rx_bytes numeric,tx_bytes numeric,
          coverage_s double precision,cutover_at timestamptz,
          recovered_rx_bytes numeric,recovered_tx_bytes numeric);
        insert into legacy_day values
          ({d},'2026-10-31','eth0','wan',100,8,600,'2026-11-01',123,7);
        create temporary table archive_bucket as table legacy_bucket;
        create temporary table archive_day as table legacy_day;
        do $$$$begin
          if exists(select * from legacy_bucket except all select * from archive_bucket)
           or exists(select * from archive_bucket except all select * from legacy_bucket)
           or exists(select * from legacy_day except all select * from archive_day)
           or exists(select * from archive_day except all select * from legacy_day)
          then raise exception 'archive mismatch';end if;
          if exists(select 1 from archive_bucket where bucket+interval '15 min' > '{cut}')
           or exists(select 1 from archive_day where least(day::timestamp at time zone 'UTC'+interval '1 day',cutover_at) > '{cut}')
          then raise exception 'cross-cutover legacy row';end if;
          if (select sum(rx_bytes-recovered_rx_bytes) from archive_day)<>-23
          then raise exception 'signed legacy correction lost';end if;
        end$$$$;
        """.replace('$$$$','$$'),role=False)
        policy=json.loads(self.sql(f"select monitor_v2.set_billing_policy({owner},{d},0,8,'Asia/Kolkata',null)"))
        self.assertEqual(policy['start_day'],8)
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_buckets where device_id={d}"),'0')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_unallocated where device_id={d}"),'0')
        result=json.loads(self.sql(self.ingest(self.batch())))
        self.assertEqual(result['items'][0]['status'],'stored')
        self.assertEqual(self.sql(f"select sum(rx_bytes)::text from monitor_v2.traffic_unallocated where device_id={d}"),'123')

    def batch(self):
        return {'schema_version': 2, 'device_id': self.device, 'boot_id': self.boot,
                'producer_id': self.producer, 'batch_id': uid(), 'sent_uptime_ms': 61000,
                'items': [{'stream': 'traffic', 'seq': 1, 'source_ms': 10000,
                           'interval_start_ms': 0, 'policy_revision': 1, 'observed_at': None,
                           'status': 'valid', 'values': {'rx_bytes_delta': '123', 'tx_bytes_delta': '7'}}]}

    def ingest(self, batch):
        return rpc('ingest', self.token, json.dumps(batch))

    def recover(self, batch):
        return rpc('recover_batch', self.token, self.device, self.boot,
                   self.producer, batch['batch_id'])

    def count(self, table, batch):
        return int(self.sql(f"select count(*) from monitor_v2.{table} where device_id={literal(self.device)} and batch_id={literal(batch['batch_id'])}", role=False))

    def race(self, first, second, *, error=None, before_release=None, rollback=False):
        # First transaction executes its complete operation but withholds COMMIT.
        # The second must be observed waiting on a real PostgreSQL lock; merely
        # running two asynchronous queries is insufficient to establish a race.
        holder = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, env=self.env)
        waiter = None
        try:
            holder.stdin.write(('begin;set role service_role;' + first + ';\n\\echo READY\n').encode())
            holder.stdin.flush()
            output = b''
            until = time.monotonic() + 10
            while b'READY\n' not in output:
                left = until - time.monotonic()
                if left <= 0 or not select.select([holder.stdout], [], [], left)[0]:
                    self.fail('first transaction did not acquire lock')
                chunk = os.read(holder.stdout.fileno(), 65536)
                if not chunk:
                    self.fail('first transaction failed: ' + holder.stderr.read().decode())
                output += chunk
            app = 'nicx-race-' + uid()
            waiter = subprocess.Popen(self.command + ['-c', 'set role service_role;' + second],
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                      env={**self.env, 'PGAPPNAME': app}, text=True)
            until = time.monotonic() + 8
            while self.sql(f"select count(*) from pg_stat_activity where application_name={literal(app)} and wait_event_type='Lock'", role=False) != '1':
                if waiter.poll() is not None:
                    self.fail('second transaction finished without waiting: ' + str(waiter.communicate()))
                if time.monotonic() >= until:
                    self.fail('second transaction did not enter a lock wait')
                time.sleep(.02)
            if before_release:
                before_release(app)
            holder.stdin.write(b'rollback;\n' if rollback else b'commit;\n')
            holder.stdin.flush()
            holder.stdin.close()
            self.assertEqual(holder.wait(timeout=10), 0, holder.stderr.read().decode())
            stdout, stderr = waiter.communicate(timeout=10)
            if error:
                self.assertNotEqual(waiter.returncode, 0)
                self.assertIn(error, stderr)
            else:
                self.assertEqual(waiter.returncode, 0, stderr)
            return output.decode().split('READY\n')[0].strip(), stdout.strip()
        finally:
            for proc in (holder, waiter):
                if proc is not None:
                    if proc.poll() is None:
                        proc.kill()
                        proc.wait(timeout=5)
                    for pipe in (proc.stdin, proc.stdout, proc.stderr):
                        if pipe is not None and not pipe.closed:
                            pipe.close()

    def test_ingest_commit_wins_and_recovery_returns_exact_receipt(self):
        batch = self.batch()
        first, second = self.race(self.ingest(batch), self.recover(batch))
        self.assertEqual(json.loads(first), json.loads(second))
        self.assertEqual(json.loads(second)['items'][0]['status'], 'stored')
        self.assertEqual(self.count('receipts', batch), 1)
        self.assertEqual(self.count('batch_fences', batch), 0)

    def test_recovery_commit_wins_and_fenced_ingest_fails(self):
        batch = self.batch()
        first, _ = self.race(self.recover(batch), self.ingest(batch), error='batch fenced')
        self.assertTrue(json.loads(first)['abandoned'])
        self.assertEqual(self.count('receipts', batch), 0)
        self.assertEqual(self.count('batch_fences', batch), 1)

    def test_rolled_back_ingest_can_be_fenced(self):
        batch = self.batch()
        _, second = self.race(self.ingest(batch), self.recover(batch), rollback=True)
        self.assertTrue(json.loads(second)['abandoned'])
        self.assertEqual(self.count('receipts', batch), 0)
        self.assertEqual(self.count('batch_fences', batch), 1)

    def test_preparation_supersedes_waiting_confirmation(self):
        old_boot, old_producer, new_boot, new_producer = [uid() for _ in range(4)]
        old_ch = self.prepare(old_boot, old_producer)
        first, _ = self.race(self.prepare_query(new_boot, new_producer),
                             self.confirm_query(old_ch, old_boot, old_producer),
                             error='expired or superseded')
        self.assertTrue(self.confirm(json.loads(first)['challenge'], new_boot, new_producer)['active'])

    def test_concurrent_confirmation_is_idempotent(self):
        boot, producer = uid(), uid()
        challenge = self.prepare(boot, producer)
        query = self.confirm_query(challenge, boot, producer)
        first, second = self.race(query, query)
        self.assertEqual(json.loads(first), json.loads(second))
        self.assertTrue(json.loads(second)['active'])

    def test_credential_rotation_wins_against_ingest(self):
        batch = self.batch()
        fresh = uuid.uuid4().hex + uuid.uuid4().hex
        self.race(rpc('change_credential', self.owner, self.device, fresh),
                  self.ingest(batch), error='invalid credential')
        self.assertEqual(self.count('receipts', batch), 0)

    def test_rotation_invalidates_pending_challenge(self):
        boot, producer = uid(), uid()
        challenge = self.prepare(boot, producer)
        fresh = uuid.uuid4().hex + uuid.uuid4().hex
        self.race(rpc('change_credential', self.owner, self.device, fresh),
                  self.confirm_query(challenge, boot, producer), error='invalid credential')
        self.sql(self.confirm_query(challenge, boot, producer, fresh), error='expired or superseded')
        self.assertTrue(self.confirm(self.prepare(boot, producer, fresh), boot, producer, fresh)['active'])

    def test_confirmation_expiry_is_checked_after_lock_wait(self):
        boot, producer = uid(), uid()
        challenge = self.prepare(boot, producer)
        self.sql(f"update monitor_v2.registration_challenges set issued_at=clock_timestamp()-interval '58 seconds' where device_id={literal(self.device)}")
        def wait_past_expiry(app):
            # Verify the waiting statement actually started before expiry.
            self.assertEqual(self.sql(f"select (a.query_start<c.issued_at+interval '60 seconds')::text from pg_stat_activity a cross join monitor_v2.registration_challenges c where a.application_name={literal(app)} and c.device_id={literal(self.device)}", role=False), 'true')
            time.sleep(2.2)
        self.race(f"select 1 from monitor_v2.credentials where device_id={literal(self.device)} for update",
                  self.confirm_query(challenge, boot, producer),
                  error='expired or superseded', before_release=wait_past_expiry)

    def test_tenth_admitted_prepare_can_confirm_once(self):
        self.sql(f"update monitor_v2.credentials set window_start=clock_timestamp(),window_count=9 where device_id={literal(self.device)}")
        boot, producer = uid(), uid()
        challenge = self.prepare(boot, producer)
        first = self.confirm(challenge, boot, producer)
        self.assertEqual(self.confirm(challenge, boot, producer), first)
        self.assertEqual(self.sql(f"select window_count from monitor_v2.credentials where device_id={literal(self.device)}"), '10')
        self.sql(self.prepare_query(uid(), uid()), error='rate limited')


    def test_resealed_subset_does_not_double_count_traffic_in_either_order(self):
        for original_first in (True, False):
            original = self.batch()
            # Separate monotonic intervals and observation IDs for the two
            # races, but keep the observation unchanged within each pair.
            if not original_first:
                original['items'][0].update(seq=2, source_ms=20000, interval_start_ms=10000)
            subset = {**original, 'batch_id': uid(), 'items': list(original['items'])}
            original['items'].append({'stream': 'logs', 'seq': 1 if original_first else 2,
                                      'source_ms': 10000, 'interval_start_ms': None,
                                      'policy_revision': 1, 'observed_at': None, 'status': 'valid',
                                      'detail': {'severity': 4, 'service': 'fixture', 'message': 'private'}})
            first, second = (original, subset) if original_first else (subset, original)
            a, b = self.race(self.ingest(first), self.ingest(second))
            self.assertEqual(json.loads(a)['items'][0]['status'], 'stored')
            self.assertEqual(json.loads(b)['items'][0]['status'], 'duplicate')
            self.assertEqual(self.count('receipts', first), 1)
            self.assertEqual(self.count('receipts', second), 1)
        self.assertEqual(self.sql(f"select rx_bytes::text||':'||tx_bytes::text||':'||rx_covered_ms::text from monitor_v2.traffic_unallocated where device_id={literal(self.device)}"), '246:14:20000')


    def test_parallel_role_admission_cannot_partially_commit_combined_scope(self):
        first=self.batch()
        first['items'][0].update(status='partial',values={'rx_bytes_delta':None,'tx_bytes_delta':None},
                                 detail={'uplinks':{'wan':{'ifindex':1,'rx_bytes_delta':'123','tx_bytes_delta':'7'}}})
        second=self.batch()
        second['items'][0].update(seq=2,detail={'uplinks':{'wan':{'ifindex':1,'rx_bytes_delta':'123','tx_bytes_delta':'7'}}})
        a,b=self.race(self.ingest(first),self.ingest(second))
        self.assertEqual(json.loads(a)['items'][0]['status'],'stored')
        self.assertEqual(json.loads(b)['items'][0]['reason'],'traffic_overlap')
        rows=self.sql(f"select scope||':'||rx_bytes::text from monitor_v2.traffic_unallocated where device_id={literal(self.device)} order by scope")
        self.assertEqual(rows,'wan:123')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_intervals where device_id={literal(self.device)}"),'1')


    def test_clock_evidence_downgrade_retains_exact_bytes_in_native_postgres(self):
        anchor=datetime.fromisoformat(self.sql(f"select estimated_boot_at from monitor_v2.boot_anchors where device_id={literal(self.device)} and boot_id={literal(self.boot)}"))
        epoch=uid()
        valid=self.batch()
        valid['items'][0].update(observed_at=(anchor+timedelta(seconds=10)).isoformat(),
            interval_start_at=anchor.isoformat(),detail={'clock_proof':{'start_epoch':epoch,'end_epoch':epoch,'start_sync_ms':0,'end_sync_ms':0}})
        uncertain=self.batch()
        uncertain['items'][0].update(seq=2,source_ms=20000,interval_start_ms=10000,
            observed_at=(anchor+timedelta(seconds=20)).isoformat(),interval_start_at=(anchor+timedelta(seconds=10)).isoformat(),
            detail={'clock_proof':{'start_epoch':epoch,'end_epoch':uid(),'start_sync_ms':0,'end_sync_ms':0}})
        a,b=self.race(self.ingest(valid),self.ingest(uncertain))
        self.assertEqual(json.loads(a)['items'][0]['status'],'stored')
        self.assertEqual(json.loads(b)['items'][0]['status'],'stored')
        summary=json.loads(self.sql(f"select monitor_v2.traffic_summary({literal(self.device)},now()-interval '1 day',now()+interval '1 day')"))
        self.assertEqual(summary['rx_bytes_exact'],'123')
        self.assertEqual(summary['unallocated_all_retained']['rx_bytes'],'123')
        self.assertEqual(summary['unallocated_all_retained']['rx_reported_interval_ms'],'10000')
        self.sql("set role authenticated;select monitor_v2.traffic_clock_valid('{}',0,10000)",role=False,error='permission denied')


    def test_overlapping_reported_wall_time_unions_under_credential_lock(self):
        anchor=datetime.fromisoformat(self.sql(f"select estimated_boot_at from monitor_v2.boot_anchors where device_id={literal(self.device)} and boot_id={literal(self.boot)}"))
        anchor=anchor.replace(microsecond=anchor.microsecond//1000*1000)
        epoch=uid()
        first=self.batch()
        first['items'][0].update(observed_at=(anchor+timedelta(seconds=10)).isoformat(),
            interval_start_at=anchor.isoformat(),detail={'clock_proof':{'start_epoch':epoch,'end_epoch':epoch,'start_sync_ms':0,'end_sync_ms':0}})
        second=self.batch()
        second['items'][0].update(seq=2,source_ms=20000,interval_start_ms=10000,
            observed_at=(anchor+timedelta(seconds=15)).isoformat(),interval_start_at=(anchor+timedelta(seconds=5)).isoformat(),
            detail={'clock_proof':{'start_epoch':epoch,'end_epoch':epoch,'start_sync_ms':0,'end_sync_ms':0}})
        a,b=self.race(self.ingest(first),self.ingest(second))
        self.assertEqual(json.loads(a)['items'][0]['status'],'stored')
        self.assertEqual(json.loads(b)['items'][0]['status'],'stored')
        summary=json.loads(self.sql(f"select monitor_v2.traffic_summary({literal(self.device)},now()-interval '1 day',now()+interval '1 day')"))
        self.assertEqual(summary['rx_bytes_exact'],'246')
        self.assertEqual(summary['rx_reported_interval_ms'],'20000')
        self.assertEqual(summary['wall_coverage']['rx_observed_wall_ms'],'15000')
        self.assertEqual(summary['wall_coverage']['tx_observed_wall_ms'],'15000')
        self.assertEqual(json.loads(self.sql(self.ingest(first))),json.loads(a))
        self.sql("set role authenticated;select monitor_v2.coverage_merge('{}','{}')",role=False,error='permission denied')


    def test_notification_claim_skips_locked_row_and_fences_expired_lease(self):
        incident=uid()
        self.sql(f"select monitor_v2.set_notification_enabled({literal(self.owner)},{literal(self.device)},true)")
        self.sql(f"insert into monitor_v2.alert_incidents(device_id,id,metric,opened_at) values({literal(self.device)},{literal(incident)},'cpu',now())")
        claim=rpc('claim_notifications',self.owner,1)
        holder=subprocess.Popen(self.command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=self.env)
        try:
            holder.stdin.write(('begin;set role service_role;'+claim+';\n\\echo READY\n').encode())
            holder.stdin.flush()
            out=b''
            until=time.monotonic()+10
            while b'READY\n' not in out:
                left=until-time.monotonic()
                self.assertGreater(left,0)
                self.assertTrue(select.select([holder.stdout],[],[],left)[0])
                chunk=os.read(holder.stdout.fileno(),65536)
                self.assertTrue(chunk);out+=chunk
            first=json.loads(out.splitlines()[0])[0]
            self.assertEqual(json.loads(self.sql(claim)),[])
            holder.stdin.write(b'commit;\n\\q\n');holder.stdin.flush()
            holder.communicate(timeout=10)
            self.assertEqual(holder.returncode,0)
        finally:
            if holder.poll() is None:holder.kill();holder.communicate()
        self.assertEqual(json.loads(self.sql(claim)),[])
        self.sql(f"update monitor_v2.notification_outbox set lease_until=now()-interval '1 second' where device_id={literal(self.device)}")
        next_lease=json.loads(self.sql(claim))[0]
        self.assertNotEqual(first['lease_id'],next_lease['lease_id'])
        self.assertEqual(next_lease['attempts'],2)
        def finish(lease):
            return self.sql(f"select monitor_v2.finish_notification({literal(self.device)},{literal(incident)},'opened',{literal(lease)},true)")
        self.assertEqual(finish(first['lease_id']),'f')
        self.assertEqual(finish(next_lease['lease_id']),'t')
        self.assertEqual(json.loads(self.sql(claim)),[])
        self.sql("set role authenticated;select monitor_v2.claim_notifications("+literal(self.owner)+",1)",role=False,error='permission denied')

    def test_notification_capacity_serializes_concurrent_incidents(self):
        d=literal(self.device)
        self.sql(f"select monitor_v2.set_notification_enabled({literal(self.owner)},{d},true)")
        self.sql(f"insert into monitor_v2.alert_incidents(device_id,metric,opened_at,resolved_at) select {d},'cpu',now(),now() from generate_series(1,255)")
        self.race(f"insert into monitor_v2.alert_incidents(device_id,metric,opened_at) values({d},'cpu',now())",
                  f"insert into monitor_v2.alert_incidents(device_id,metric,opened_at) values({d},'memory',now())")
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.notification_outbox where device_id={d}"),'256')
        self.assertEqual(self.sql(f"select suppressed_count from monitor_v2.notification_enabled where device_id={d}"),'1')

    def test_concurrent_credential_cas_retries_and_revoke_fence(self):
        replacement=uuid.uuid4().hex+uuid.uuid4().hex
        def change(revision,hash):
            return f"select monitor_v2.change_credential_cas({literal(self.owner)},{literal(self.device)},{revision},{literal(hash) if hash else 'null'})"
        first,second=self.race(change(1,replacement),change(1,replacement))
        self.assertEqual(json.loads(first),{'ok':True,'revision':'2'})
        self.assertEqual(json.loads(second),json.loads(first))
        self.sql(change(2,None))
        self.sql(change(1,replacement),error='credential revision changed')
        fresh=uuid.uuid4().hex+uuid.uuid4().hex
        self.sql(change(3,fresh))
        self.sql(change(2,None),error='credential revision changed')
        self.assertEqual(json.loads(self.sql(rpc('credential_status',self.owner,self.device))),{'revision':'4','revoked':False})
        self.assertEqual(json.loads(self.sql(rpc('check_credential',fresh,self.device))),{'ok':True,'protocol_version':2})
        self.sql(rpc('check_credential',replacement,self.device),error='invalid credential')

    def test_concurrent_enrollment_same_attempt_is_one_device(self):
        code=uuid.uuid4().hex+uuid.uuid4().hex
        key=uuid.uuid4().hex+uuid.uuid4().hex
        device=uid()
        self.sql(rpc('issue_enrollment',self.owner,code,'fixture enrollment'))
        query=rpc('enroll_device',code,key,device)
        first,second=self.race(query,query)
        self.assertEqual(json.loads(first),{'device_id':device})
        self.assertEqual(json.loads(second),json.loads(first))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.devices where owner_id={literal(self.owner)}"),'2')
        self.sql(rpc('enroll_device',code,key,uid()),error='invalid credential')
        self.sql(rpc('enroll_device',code,self.token,device),error='invalid credential')
        self.sql(f"update monitor_v2.enrollment_codes set expires_at=clock_timestamp()+interval '2 seconds' where owner_id={literal(self.owner)}")
        lock=f"select pg_advisory_xact_lock(hashtextextended({literal(self.owner)},24612))"
        def wait_for_expiry(app):
            self.assertEqual(self.sql(f"select (a.query_start<c.expires_at)::text from pg_stat_activity a cross join monitor_v2.enrollment_codes c where a.application_name={literal(app)} and c.owner_id={literal(self.owner)}",role=False),'true')
            time.sleep(2.2)
        self.race(lock,query,error='expired enrollment',before_release=wait_for_expiry)

    def test_structural_revision_changes_once_across_concurrent_receipts(self):
        def revision():
            return int(self.sql(f"select structure_revision from monitor_v2.device_live where device_id={literal(self.device)}"))
        def structural(seq,src,zone):
            batch=self.batch()
            batch['items']=[dict(stream='structural',seq=seq,source_ms=src,interval_start_ms=None,
                policy_revision=1,observed_at=None,status='valid',detail=dict(kind='timezone',payload=dict(zone=zone)))]
            return batch
        initial=revision()
        newest=structural(1,30000,'Asia/Kolkata')
        older=structural(2,10000,'UTC')
        self.race(self.ingest(newest),self.ingest(older))
        self.assertEqual(revision(),initial+1)
        self.assertEqual(json.loads(self.sql(rpc('current_structure',self.device)))['timezone']['payload']['zone'],'Asia/Kolkata')
        self.sql(self.ingest(newest))
        self.sql(self.ingest(self.batch()))
        self.assertEqual(revision(),initial+1)

    def test_diagnostic_poll_and_result_expiry_after_credential_lock_wait(self):
        d=literal(self.device)
        job=uid()
        request=rpc('request_diagnostic',self.owner,self.device,job,'system')
        poll=rpc('poll_diagnostic',self.token,self.device,self.boot,self.producer,20000)
        self.sql(request)
        hold=f"select 1 from monitor_v2.credentials where device_id={d} for update"
        def expire():
            self.sql(f"update monitor_v2.diagnostic_requests set expires_at=clock_timestamp()+interval '2 seconds' where device_id={d} and id={literal(job)}")
        def wait_for_expiry(app):
            self.assertEqual(self.sql(f"select (a.query_start<r.expires_at)::text from pg_stat_activity a cross join monitor_v2.diagnostic_requests r where a.application_name={literal(app)} and r.device_id={d} and r.id={literal(job)}",role=False),'true')
            time.sleep(2.2)
        expire()
        _,reply=self.race(hold,poll,before_release=wait_for_expiry)
        self.assertEqual(json.loads(reply),{'request':None})
        self.sql(f"update monitor_v2.diagnostic_requests set expires_at=now()+interval '10 minutes' where device_id={d} and id={literal(job)}")
        self.assertEqual(json.loads(self.sql(poll))['request']['id'],job)
        batch=self.batch()
        batch['items']=[dict(stream='diagnostics',seq=1,source_ms=30000,interval_start_ms=None,policy_revision=1,
                             observed_at=None,status='valid',detail=dict(kind='system',request_id=job,snapshot={'status':'unavailable_or_oversize'}))]
        expire()
        _,reply=self.race(hold,self.ingest(batch),before_release=wait_for_expiry)
        self.assertEqual(json.loads(reply)['items'][0]['reason'],'diagnostic_request')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.diagnostic_requests where device_id={d} and completed_at is not null"),'0')

    def test_registration_daily_quota_serializes_and_preserves_known_retries(self):
        d=literal(self.device)
        self.sql(f"update monitor_v2.credentials set registration_count=63,window_count=0 where device_id={d}")
        first,other=uid(),uid()
        def reg(producer,boot=self.boot):
            return rpc('register_producer',self.token,self.device,boot,producer,61000)
        self.race(reg(first),reg(other),error='registration daily quota')
        self.assertEqual(self.sql(f"select registration_count from monitor_v2.credentials where device_id={d}"),'64')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.producers where device_id={d}"),'2')
        self.assertTrue(json.loads(self.sql(reg(first)))['active'])
        self.assertFalse(json.loads(self.sql(reg(self.producer)))['active'])
        replacement=uuid.uuid4().hex+uuid.uuid4().hex
        self.sql(rpc('change_credential',self.owner,self.device,replacement))
        self.token=replacement
        self.sql(reg(other),error='registration daily quota')
        self.sql(f"update monitor_v2.credentials set registration_day=(now() at time zone 'UTC')::date-1 where device_id={d}")
        self.assertTrue(json.loads(self.sql(reg(other)))['active'])
        self.assertEqual(self.sql(f"select registration_count from monitor_v2.credentials where device_id={d}"),'1')

    def test_registration_lifetime_and_allocation_guards_keep_replay_fences(self):
        d,b=literal(self.device),literal(self.boot)
        self.sql(f"insert into monitor_v2.producers(device_id,boot_id,producer_id) select {d},{b},gen_random_uuid() from generate_series(1,32766)")
        def reg(producer,boot=self.boot):
            return rpc('register_producer',self.token,self.device,boot,producer,61000)
        first,other=uid(),uid()
        self.race(reg(first),reg(other),error='registration identity quota')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.producers where device_id={d}"),'32768')
        status=json.loads(self.sql(rpc('registration_status',self.owner,self.device)))
        self.assertEqual(status['lifetime_used'],32768)
        self.assertEqual(status['lifetime_limit'],32768)
        self.sql(rpc('registration_status',uid(),self.device),error='device not owned')
        self.assertTrue(json.loads(self.sql(reg(first)))['active'])
        self.sql(reg(uid(),uid()),error='registration identity quota')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.boot_anchors where device_id={d}"),'1')
        self.sql(rpc('reclaim',self.device,5000))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.producers where device_id={d}"),'32768')

    def test_registration_confirm_rechecks_storage_after_challenge(self):
        target=uid()
        ch=self.prepare(producer=target)
        try:
            self.sql("update monitor_v2.storage_health set allocated_bytes=335544320")
            self.sql(self.confirm_query(ch,producer=target),error='registration storage budget hard limit')
            self.assertEqual(self.sql(f"select count(*) from monitor_v2.producers where device_id={literal(self.device)}"),'1')
            self.assertEqual(json.loads(self.sql(self.confirm_query(ch,producer=self.producer)))['active'],True)
            self.sql("update monitor_v2.storage_health set allocated_bytes=0,measured_at=now()-interval '16 minutes'")
            self.sql(self.confirm_query(ch,producer=target),error='registration storage budget unavailable')
            self.sql("update monitor_v2.storage_health set measured_at=now()")
            self.assertTrue(self.confirm(ch,producer=target)['active'])
        finally:
            self.sql("update monitor_v2.storage_health set allocated_bytes=0,measured_at=now()")

    def test_isolated_dump_restore_preserves_receipts_fences_billing_and_ownership(self):
        batch=self.batch()
        ack=json.loads(self.sql(self.ingest(batch)))
        self.assertEqual(ack['items'][0]['status'],'stored')
        d=literal(self.device)
        self.sql(rpc('request_diagnostic',self.owner,self.device,uid(),'system'))
        # The second batch is explicitly fenced, not guessed abandoned.
        abandoned=self.batch();abandoned['batch_id']=uid()
        fence=rpc('recover_batch',self.token,self.device,self.boot,self.producer,abandoned['batch_id'])
        self.assertTrue(json.loads(self.sql(fence))['abandoned'])
        other=uid()
        self.sql(f"insert into auth.users values({literal(other)})",role=False)
        tables=('devices','credentials','producers','boot_anchors','receipts','batch_fences',
                'observations','traffic_unallocated','traffic_intervals','metric_rollups',
                'device_live','diagnostic_requests','billing_policies')
        # Per-table order-independent digest of all synthetic rows. Hashes
        # are compared in memory only; no fixture credentials printed.
        def digest(table):
            return f"select count(*),md5(coalesce(string_agg(md5(to_jsonb(t)::text),',' order by md5(to_jsonb(t)::text)),'')) from monitor_v2.{table} t"
        expected={t:self.sql(digest(t),role=False) for t in tables}
        archive=self.sock/'restore-fixture.dump'
        connection=['-h',str(self.sock),'-p','55439','-U','nicx_fixture']
        self.sql('create database restore_fixture',role=False)
        restored=self.command[:-1]+['restore_fixture']
        def query(q,role=True):
            return subprocess.check_output(restored+['-c',('set role service_role;' if role else '')+q],
                                           env=self.env,text=True,timeout=30).strip()
        try:
            subprocess.run([str(self.bin/'pg_dump'),*connection,'-d','postgres','-Fc','-f',str(archive)],
                           env=self.env,check=True,capture_output=True,timeout=60)
            subprocess.run([str(self.bin/'pg_restore'),*connection,'-d','restore_fixture','--exit-on-error',str(archive)],
                           env=self.env,check=True,capture_output=True,timeout=60)
            self.assertEqual({t:query(digest(t),False) for t in tables},expected)
            self.assertEqual(json.loads(query(self.ingest(batch))),ack)
            self.assertTrue(json.loads(query(fence))['abandoned'])
            self.assertEqual(query(digest('traffic_unallocated'),False),expected['traffic_unallocated'])
            for owner,count in ((self.owner,'1'),(other,'0')):
                self.assertEqual(query(f"set role authenticated;set request.jwt.claim.sub={literal(owner)};select count(*) from monitor_v2.devices where id={d}",False),count)
            # Sequence positions must survive restore too.
            new=self.batch();new['batch_id']=uid();new['items'][0].update(seq=2,source_ms=20000,interval_start_ms=10000)
            self.assertEqual(json.loads(query(self.ingest(new)))['items'][0]['status'],'stored')
            self.assertEqual(query(f"select sum(rx_bytes)::text from monitor_v2.traffic_unallocated where device_id={d} and scope='combined'"),'246')
        finally:
            self.sql('drop database restore_fixture',role=False)
            archive.unlink(missing_ok=True)

    def test_exposed_schema_has_only_reviewed_owner_read_privileges(self):
        # Audit the actual catalog, not SQL text or a few representative RPCs.
        tables=json.loads(self.sql("""select jsonb_agg(jsonb_build_object(
          'name',c.relname,'rls',c.relrowsecurity,
          'anon',has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                 or has_any_column_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,REFERENCES'),
          'owner_read',has_table_privilege('authenticated',c.oid,'SELECT') or has_any_column_privilege('authenticated',c.oid,'SELECT'),
          'owner_write',has_table_privilege('authenticated',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                 or has_any_column_privilege('authenticated',c.oid,'INSERT,UPDATE,REFERENCES')))
          from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='monitor_v2' and c.relkind in ('r','p','v','m','f')"""))
        self.assertTrue(all(t['rls'] and not t['anon'] and not t['owner_write'] for t in tables),tables)
        self.assertEqual({t['name'] for t in tables if t['owner_read']},{
            'devices','producers','receipts','observations','observation_blocks','structural_versions',
            'traffic_intervals','traffic_buckets','traffic_boundary','traffic_unallocated','billing_policies',
            'device_live','collector_latest','structural_latest','diagnostic_requests','metric_rollups',
            'alert_rules','alert_incidents'})
        functions=json.loads(self.sql("""select jsonb_agg(jsonb_build_object(
          'name',p.proname,'definer',p.prosecdef,'fixed_path',coalesce(p.proconfig @> array['search_path=pg_catalog'],false),
          'anon',has_function_privilege('anon',p.oid,'EXECUTE'),
          'owner',has_function_privilege('authenticated',p.oid,'EXECUTE')))
          from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='monitor_v2'"""))
        self.assertTrue(all(not f['definer'] and f['fixed_path'] and not f['anon'] for f in functions),functions)
        self.assertEqual({f['name'] for f in functions if f['owner']},{
            'stream_code','stream_name','tier_span','tier_bucket_end','tier_cutoff','billing_bounds',
            'traffic_summary','monthly_usage_summary','current_structure','diagnostic_status',
            'raw_history','rollup_history','observation_detail','diagnostic_result'})
        self.assertEqual(self.sql("select has_schema_privilege('anon','monitor_v2','USAGE'),has_schema_privilege('authenticated','monitor_v2','CREATE')"),'f|f')
        self.assertEqual(self.sql("""select has_column_privilege('authenticated','monitor_v2.receipts','fingerprint','SELECT'),
            has_column_privilege('authenticated','monitor_v2.receipts','disposition','SELECT'),
            has_column_privilege('authenticated','monitor_v2.observations','fingerprint','SELECT'),
            has_column_privilege('authenticated','monitor_v2.structural_versions','fingerprint','SELECT')"""),'f|f|f|f')
        self.assertEqual(self.sql("""select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='monitor_v2' and c.relkind='S' and
          (has_sequence_privilege('anon',c.oid,'USAGE,SELECT,UPDATE') or has_sequence_privilege('authenticated',c.oid,'USAGE,SELECT,UPDATE'))"""),'0')

    def test_mixed_block_pruning_is_atomic_with_exact_replay(self):
        batch=self.batch()
        base=dict(seq=1,source_ms=20000,interval_start_ms=None,policy_revision=1,observed_at=None,status='valid')
        batch['items'] += [dict(base,stream='wifi',detail={'stations':[]}),
                           dict(base,stream='logs',detail={'severity':5,'service':'fixture','message':'keep'})]
        ack=json.loads(self.sql(self.ingest(batch)))
        key=self.sql(f"select id from monitor_v2.receipts where batch_id={literal(batch['batch_id'])}")
        original=json.loads(self.sql(f"select items from monitor_v2.observation_blocks where id={key}"))
        self.sql(f"update monitor_v2.receipts set received_at=now()-interval '4 days' where id={key}",role=False)
        result,replay=self.race(rpc('reclaim',self.device,5000),self.ingest(batch))
        self.assertEqual(json.loads(result)['compacted_blocks'],1)
        self.assertEqual(json.loads(replay),ack)
        retained=json.loads(self.sql(f"select items from monitor_v2.observation_blocks where id={key}"))
        self.assertEqual(retained,[i if i['stream']=='logs' else None for i in original])
        again=json.loads(self.sql(rpc('reclaim',self.device,5000)))
        self.assertEqual(again['compacted_blocks'],0)
        self.assertEqual(json.loads(self.sql(self.ingest(batch))),ack)

    def test_maintenance_race_preserves_receipt_for_replay(self):
        batch = self.batch()
        ack = json.loads(self.sql(self.ingest(batch)))
        self.sql(f"update monitor_v2.receipts set received_at=now()-interval '4 days' where batch_id={literal(batch['batch_id'])}", role=False)
        _, result = self.race(rpc('reclaim', self.device, 5000), self.ingest(batch))
        self.assertEqual(json.loads(result), ack)
        self.assertEqual(self.count('receipts', batch), 1)

if __name__ == '__main__':
    unittest.main(verbosity=2)

