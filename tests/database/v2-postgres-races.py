#!/usr/bin/env python3
"""Real PostgreSQL V2 lock races; creates and destroys its own socket-only cluster.

Run with NICX_PG_BIN=/path/to/postgresql/bin and optionally NICX_PG_SHARE.
Never accepts a database URL or connects to a deployed database.
"""
import json
import hashlib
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
LINEAGE = json.loads((ROOT / 'tests/database/fixture-lineage.json').read_text())
SCHEMA = tuple(name.removeprefix('compact-').removesuffix('.sql') for name in LINEAGE['selected_v2'])

def actual_v1_application_paths():
    # The managed cron migration is part of the immutable source lineage but
    # requires the managed extension; never execute it in disposable PG17.
    # The standalone ACL correction is not an applied migration-history
    # entry. Apply its pinned SQL separately in this disposable source
    # fixture to reproduce the corrected V1 permissions; do not count
    # it as one of the 21 deployed migrations.
    entries = LINEAGE['actual_v1']
    if len(entries) != 21 or len({e['path'] for e in entries}) != 21:
        raise AssertionError('expected 21 distinct deployed V1 migrations')
    for entry in [*entries, LINEAGE['standalone_acl']]:
        path = ROOT / entry['path']
        if hashlib.sha256(path.read_bytes()).hexdigest() != entry['sha256']:
            raise AssertionError(f'immutable V1 fixture changed: {entry["path"]}')
        if entry['path'] != LINEAGE['managed_cron']:
            yield path


def uid():
    return str(uuid.uuid4())

def literal(value):
    return "'" + str(value).replace("'", "''") + "'"

def rpc(name, *args):
    return 'select monitor_v2.' + name + '(' + ','.join(literal(x) for x in args) + ')'

class PostgreSQLRaces(unittest.TestCase):
    schema_dir = ROOT / "v2/schema"
    permissive_defaults = False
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
        if cls.permissive_defaults:
            cls.sql("alter default privileges grant all on tables to anon,authenticated,service_role;"
                    "alter default privileges grant all on sequences to anon,authenticated,service_role;"
                    "alter default privileges grant execute on functions to anon,authenticated,service_role;",role=False)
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

    # Stable fixture name also used by the separate private archive rehearsal.
    def test_actual_v1_schema_offline_transfer_archive_and_rollback(self):
        """Real V1 migrations and V2 schema, synthetic data only.

        This is a rehearsal, not a private migration utility. The isolated
        source backup remains complete; the target receives only the same
        device/owner, immutable archive binding and a revoked placeholder.
        Fresh V2 authorization is a separate normal owner CAS operation.
        """
        source,target,rollback,delta_restore='migration_source','migration_target','migration_rollback','migration_delta_restore'
        archive=self.sock/'synthetic-v1-transfer.dump'
        target_archive=self.sock/'synthetic-v2-delta.dump'
        conn=['-h',str(self.sock),'-p','55439','-U','nicx_fixture']
        owner,other,device,boot=uid(),uid(),uid(),uid()
        old_token,new_token='a'*64,'b'*64
        d,o,b=map(literal,(device,owner,boot))

        def query(database,sql,role=False,error=None):
            r=subprocess.run(self.command[:-1]+[database,'-c',('set role service_role;' if role else '')+sql],
                             env=self.env,capture_output=True,text=True,timeout=60)
            if error is not None:
                self.assertTrue(r.returncode and error in r.stderr,r.stderr)
            else:
                self.assertEqual(r.returncode,0,r.stderr)
            return r.stdout.strip()

        def load(database,path):
            # Migrations execute atomically in the real migration runner.
            # Preserve that contract, including explicit LOCK TABLE statements.
            result=subprocess.run(self.command[:-1]+[database,'--single-transaction','-f',str(path)],env=self.env,
                                  capture_output=True,text=True,timeout=60)
            self.assertEqual(result.returncode,0,f'{path.name}: {result.stderr}')

        def backup(database,path):
            subprocess.run([str(self.bin/'pg_dump'),*conn,'-d',database,'-Fc','-f',str(path)],
                           env=self.env,check=True,capture_output=True,timeout=60)

        def restore(database,path):
            subprocess.run([str(self.bin/'pg_restore'),*conn,'-d',database,'--exit-on-error',str(path)],
                           env=self.env,check=True,capture_output=True,timeout=60)

        def digests(database,schemas):
            names=query(database,"select quote_ident(schemaname)||'.'||quote_ident(tablename) from pg_tables "
                        "where schemaname in ("+','.join(map(literal,schemas))+") order by 1").splitlines()
            return {name:query(database,f"select count(*),sha256(convert_to(coalesce(string_agg("
                  f"encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex'),',' order by to_jsonb(t)::text),''),'UTF8')) from {name} t")
                    for name in names}

        def owner_count(database,schema,user):
            return query(database,f"set role authenticated;set request.jwt.claim.sub={literal(user)};"
                         f"select count(*) from {schema}.devices where id={d}")

        try:
            for name in (source,target,rollback,delta_restore):
                self.sql('create database '+name,role=False)
            for database in (source,target):
                query(database,"create schema auth;create table auth.users(id uuid primary key);"
                      "create function auth.uid() returns uuid language sql stable as "
                      "$$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;"
                      "grant usage on schema auth to authenticated,service_role;"
                      "grant execute on function auth.uid() to authenticated,service_role;"
                      f"insert into auth.users values({o}),({literal(other)})")
            query(source,"create schema storage;"
                  "create table storage.buckets(id text primary key,name text,public bool,file_size_limit bigint,allowed_mime_types text[]);"
                  "create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,metadata jsonb);"
                  "alter table storage.objects enable row level security;"
                  "grant usage on schema storage to authenticated;grant select on storage.objects to authenticated")
            for path in actual_v1_application_paths():load(source,path)
            for name in SCHEMA:load(target,self.schema_dir/f'compact-{name}.sql')

            query(source,f"""insert into public.devices(id,owner_id,name,config) values
             ({d},{o},'synthetic archive','{{"billing_day":8,"billing_timezone":"Asia/Kolkata","monthly_quota_gb":250,
             "sample_interval":10,"upload_interval":60,"logs_enabled":true,"diagnostics_enabled":true}}');
             insert into private.device_credentials(device_id,token_hash) values({d},{literal(old_token)});
             insert into public.alert_rules(device_id,metric,operator,threshold,sustain_s,hysteresis,cooldown_s) values
              ({d},'cpu_pct','gt',85,60,5,300),({d},'latency_ms','gt',100,60,5,300);
             insert into public.client_names values({d},'fixture-client','fixture label');
             insert into public.alerts(device_id,rule_key,severity,message) values({d},'fixture','warning','fixture incident');
             insert into public.diagnostics(device_id,boot_id,payload) values({d},{b},'{{"fixture":true}}');""")
            # Ingest through the actual V1 function, not direct writes to its
            # raw/rollup/receipt tables. The source observation predates cutover.
            observed=query(source,"select (now()-interval '1 minute')::text")
            v1={'schema_version':1,'device_id':device,'boot_id':boot,'batch_id':uid(),
                'sent_at':None,'clock_synced':True,'samples':[{'seq':1,'uptime_s':60,
                    'observed_at':observed,'cpu_pct':50,'load1':0,'mem_total_kb':100000,
                    'mem_available_kb':80000,'temp_c':42,'rx_bytes_delta':123,
                    'tx_bytes_delta':7,'elapsed_s':10,'interfaces':[{'name':'eth0','role':'wan',
                    'rx_bytes':'123','tx_bytes':'7','rx_delta':123,'tx_delta':7,'elapsed_s':10,'reset':False}]}],
                'logs':[{'seq':1,'uptime_s':60,'observed_at':observed,'severity':5,'service':'fixture',
                         'message':'synthetic log','count':1,'first_at':None,'last_at':None}]}
            v1_ingest=f"select public.ingest_batch({literal(old_token)},{literal(json.dumps(v1))}::jsonb)"
            self.assertTrue(json.loads(query(source,v1_ingest,True))['accepted'])
            query(source,f"""insert into public.bandwidth_history_days(device_id,day,interface_name,role,rx_bytes,tx_bytes,coverage_s,cutover_at,recovered_rx_bytes,recovered_tx_bytes)
              values({d},current_date-1,'eth0','wan',100,8,600,now()-interval '1 hour',123,7);
              insert into public.bandwidth_buckets(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s,uncertain_intervals)
              values({d},date_trunc('day',now())-interval '1 day','usbwan','usb0',null,0,null,1);""")
            self.assertEqual(query(source,f"select rx_bytes-recovered_rx_bytes from public.bandwidth_history_days where device_id={d}"),'-23')
            # Freeze ingestion before transfer, then preserve the exact
            # frozen archive, including original metadata and replay receipts.
            cut=query(source,f"update public.devices set revoked_at=clock_timestamp() where id={d} returning revoked_at")
            query(source,v1_ingest,True,error='invalid device credential')
            frozen=digests(source,('public','private','storage','auth'))
            self.assertEqual(owner_count(source,'public',owner),'1')
            self.assertEqual(owner_count(source,'public',other),'0')
            # The complete source backup is emergency recovery only.
            # No settings, alert rules, labels or old credential are copied
            # into the selected schema. The device ID/owner are unchanged.
            backup(source,archive)
            self.assertGreater(archive.stat().st_size,0)
            restore(rollback,archive)
            mapping=json.loads(query(source,f"select jsonb_build_object('id',id,'owner',owner_id) from public.devices where id={d}"))
            self.assertEqual(mapping,{'id':device,'owner':owner})
            placeholder=hashlib.sha256(uuid.uuid4().bytes).hexdigest()
            archive_id=uid()
            # This synthetic manifest binds the frozen source telemetry
            # witness, not a format-2 archive or proof of imported page contents.
            # The private local producer and its offline archive rehearsal
            # are separately qualified before deployment; this test covers
            # frozen source rollback, ownership and fresh V2 binding.
            manifest=json.dumps({k:v for k,v in frozen.items() if k in {
                'public.metric_samples','public.metric_rollups','public.system_logs','public.boot_sessions',
                'public.device_latest','public.diagnostics','public.bandwidth_daily',
                'public.bandwidth_buckets','public.bandwidth_history_days'}},sort_keys=True)
            mh=hashlib.sha256(manifest.encode()).hexdigest()
            stage=f"""begin;insert into monitor_v2.devices values({d},{o},'Router');
                insert into monitor_v2.credentials(device_id,token_hash,revoked) values({d},{literal(placeholder)},true);
                insert into monitor_v2.legacy_archives values({d},{literal(archive_id)},{o},{d},{literal(cut)},{len(manifest.encode())},{literal(mh)});commit"""
            query(target,stage)
            self.assertEqual(digests(rollback,('public','private','storage','auth')),frozen)
            for table in ('alert_rules','notification_enabled','billing_policies','client_names','device_successors','registration_challenges','producers'):
                self.assertEqual(query(target,'select count(*) from monitor_v2.'+table),'0',table)
            self.assertEqual(query(target,f"select count(*) from monitor_v2.devices where id={d} and owner_id={o} and name='Router'"),'1')
            self.assertEqual(json.loads(query(target,rpc('credential_status',owner,device),True)),{'revision':'1','revoked':True})
            binding=json.loads(query(target,rpc('legacy_archive_access',owner,device,archive_id),True))
            self.assertEqual(binding['source_device_id'],device)
            self.assertEqual(binding['v2_device_id'],device)
            self.assertEqual(binding['manifest_sha256'],mh)
            query(target,rpc('legacy_archive_access',other,device,archive_id),True,error='device not owned')
            query(target,rpc('change_credential_cas',other,device,1,new_token),True,error='device not owned')
            query(target,rpc('check_credential',placeholder,device),True,error='invalid credential')
            query(target,rpc('check_credential',old_token,device),True,error='invalid credential')
            rotated=json.loads(query(target,rpc('change_credential_cas',owner,device,1,new_token),True))
            self.assertEqual(rotated,{'ok':True,'revision':'2'})
            self.assertEqual(json.loads(query(target,rpc('change_credential_cas',owner,device,1,new_token),True)),rotated)
            self.assertEqual(json.loads(query(target,rpc('check_credential',new_token,device),True)),{'ok':True,'protocol_version':2})
            self.assertEqual(owner_count(target,'monitor_v2',owner),'1')
            self.assertEqual(owner_count(target,'monitor_v2',other),'0')
            for table in ('observations','receipts','metric_rollups','traffic_buckets','traffic_boundary','traffic_unallocated'):
                self.assertEqual(query(target,'select count(*) from monitor_v2.'+table),'0')
            # No synthetic legacy traffic, no credential reuse, and a new
            # boot/producer after the explicit cutover.
            vb,vp=uid(),uid()
            query(target,rpc('prepare_registration',old_token,device,vb,vp,10000),True,error='invalid credential')
            query(target,rpc('prepare_registration',placeholder,device,vb,vp,10000),True,error='invalid credential')
            ch=json.loads(query(target,rpc('prepare_registration',new_token,device,vb,vp,10000),True))['challenge']
            registered=json.loads(query(target,rpc('confirm_registration',new_token,device,vb,vp,10000,ch),True))
            self.assertTrue(registered['active'])
            self.assertEqual(query(target,'select count(*) from monitor_v2.devices'),'1')
            self.assertEqual(query(target,'select count(*) from monitor_v2.producers'),'1')
            batch={'schema_version':2,'device_id':device,'boot_id':vb,'producer_id':vp,'batch_id':uid(),
                   'sent_uptime_ms':10000,'items':[{'stream':'traffic','seq':1,'source_ms':10000,
                     'interval_start_ms':0,'policy_revision':1,'observed_at':None,'status':'valid',
                     'values':{'rx_bytes_delta':'321','tx_bytes_delta':'11'}}]}
            ingest=rpc('ingest',new_token,json.dumps(batch))
            ack=json.loads(query(target,ingest,True))
            self.assertEqual(ack['items'][0]['status'],'stored')
            self.assertEqual(json.loads(query(target,ingest,True)),ack)
            self.assertEqual(query(target,"select sum(rx_bytes)::text from monitor_v2.traffic_unallocated where scope='combined'"),'321')
            self.assertEqual(digests(source,('public','private','storage','auth')),frozen)
            # Rollback after new V2 writes must save those writes separately,
            # not replay uncertain data into V1 or silently erase them.
            delta=digests(target,('monitor_v2','auth'))
            backup(target,target_archive)
            restore(delta_restore,target_archive)
            self.assertEqual(digests(delta_restore,('monitor_v2','auth')),delta)
            self.assertEqual(json.loads(query(delta_restore,ingest,True)),ack)
            self.assertEqual(query(delta_restore,"select sum(rx_bytes)::text from monitor_v2.traffic_unallocated where scope='combined'"),'321')
            query(rollback,f"update public.devices set revoked_at=null where id={d}")
            # Resume the old protocol with an explicitly fresh credential.
            rollback_token='c'*64
            query(rollback,f"update private.device_credentials set token_hash={literal(rollback_token)},window_count=0 where device_id={d}")
            self.assertTrue(json.loads(query(rollback,v1_ingest.replace(literal(old_token),literal(rollback_token),1),True))['duplicate'])
            self.assertEqual(digests(target,('monitor_v2','auth')),delta)
            resumed=digests(rollback,('public','private','storage','auth'))
            # Only explicitly resumed access, rate admission and refreshed
            # physical allocation accounting may differ.
            for table in frozen.keys()-{'public.devices','private.device_credentials','private.storage_budget'}:
                self.assertEqual(resumed[table],frozen[table],table)
            self.assertTrue(cut)
        finally:
            for name in (delta_restore,rollback,target,source):
                self.sql('drop database if exists '+name,role=False)
            archive.unlink(missing_ok=True)
            target_archive.unlink(missing_ok=True)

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

    def race(self, first, second, *, error=None, before_release=None, rollback=False, after_wait_sql=None):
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
            if after_wait_sql:
                holder.stdin.write((after_wait_sql+';\n').encode())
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
        self.assertEqual(self.sql(f"select string_agg(scope,',' order by scope) from monitor_v2.traffic_intervals where device_id={literal(self.device)}"),'ifindex:1,wan')

    def test_fixed_dynamic_mode_switch_cannot_double_count_partial_physical_intervals(self):
        d=literal(self.device)
        scope='uplink:'+'a'*32
        def batch(seq,start,end,identity,ifindex=1,rx='7'):
            b=self.batch()
            detail={'uplinks':{identity:{'ifindex':ifindex,'rx_bytes_delta':rx,'tx_bytes_delta':'0'}}}
            if identity.startswith('uplink:'):
                detail['uplink_scope_ids']=[identity,'uplink:'+'b'*32]
            b['items'][0].update(seq=seq,source_ms=end,interval_start_ms=start,status='partial',
                                 values={'rx_bytes_delta':None,'tx_bytes_delta':None},detail=detail)
            return b
        def send(b):return json.loads(self.sql(self.ingest(b)))
        def ledger():
            return json.loads(self.sql(f"select coalesce(jsonb_object_agg(scope,rx_bytes::text),'{{}}') from monitor_v2.traffic_unallocated where device_id={d}"))
        # First fixed partial interval, then overlapping dynamic alias.
        first=batch(1,0,10000,'wan')
        alias=batch(2,1000,9000,scope,rx='99')
        a,b=self.race(self.ingest(first),self.ingest(alias))
        self.assertEqual(json.loads(a)['items'][0]['status'],'stored')
        self.assertEqual(json.loads(b)['items'][0]['reason'],'traffic_overlap')
        self.assertEqual(ledger(),{'wan':'7'})
        self.assertEqual(send(first),json.loads(a))
        # Adjacent new scope is independent and remains valid.
        second=batch(3,10000,20000,scope,rx='11')
        ack=send(second);self.assertEqual(ack['items'][0]['status'],'stored')
        # Dynamic -> legacy and legacy-role alias, both partial/no aggregate.
        back=batch(4,11000,19000,'usbwan',rx='101')
        self.assertEqual(send(back)['items'][0]['reason'],'traffic_overlap')
        self.assertEqual(send(batch(5,1000,9000,'usbwan',rx='101'))['items'][0]['reason'],'traffic_overlap')
        # A distinct physical interface is not prohibited just because the
        # clocks overlap. This leaves both independent scopes exact.
        distinct=batch(6,1000,9000,'usbwan',ifindex=2,rx='13')
        self.assertEqual(send(distinct)['items'][0]['status'],'stored')
        self.assertEqual(send(second),ack)
        self.assertEqual(ledger(),{'wan':'7',scope:'11','usbwan':'13'})
        self.assertEqual(self.sql(f"select string_agg(scope||':'||start_ms||'-'||end_ms,',' order by scope,start_ms) from monitor_v2.traffic_intervals where device_id={d}"),
                         'ifindex:1:0-20000,ifindex:2:1000-9000,'+scope+':10000-20000,usbwan:1000-9000,wan:0-10000')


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

    def test_selected_detail_history_owner_bounds_exact_values_and_reset(self):
        # Source-shaped typed projections; real native wire bridge is a
        # separate fixture witness, not inferred from these SQL rows.
        d=literal(self.device)
        def service(name,mem,memstate='active',verified=1,measured=1):
            return dict(name=name,usage_usec=100,user_usec=80,system_usec=20,memory_bytes=mem,
                peak_bytes=None,swap_bytes=None,anon_bytes=None,file_bytes=None,kernel_bytes=None,slab_bytes=None,
                oom=None,oom_kill=None,memory_state=memstate,verified_instances=verified,memory_instances=measured,
                window_s=10,core_equivalent_pct=4,cpu_pct=1)
        def memory(rows,uptime):
            return dict(process_accounting={'reason':'scan timed out or unavailable'},process_groups=[],processes=[],
                processes_uptime_s=uptime,service_resources_uptime_s=uptime,
                service_resources=dict(scope='procd_parent',online_cores=4,discovered_services=len(rows),
                    reported_services=len(rows),omitted_or_unverified=0,mapping_limit_reached=False,
                    agent_membership_verified=False,rows=rows))
        a=dict(interface='wan',handle='1:',kind='cake',attachment='root')
        z=dict(interface='usbwan',handle='2:',kind='fq_codel',attachment='parent')
        def queue(identity,byte_count):
            return dict(**identity,bytes=byte_count,packets='100',drops=None,overlimits=None,requeues=None,
                backlog_bytes=None,backlog_packets=None,ecn_marks=None,bandwidth_bps=1000000,rate_mode='limited',
                capacity_estimate_bps=2000000,max_tin_avg_delay_ms=1,max_tin_peak_delay_ms=2)
        def sqm(rows,uptime):return dict(qdiscs=rows,qdisc_status='observed',qdisc_uptime_s=uptime)
        def item(stream,seq,src,detail):
            return dict(stream=stream,seq=seq,source_ms=src,interval_start_ms=None,policy_revision=1,
                observed_at=None,status='partial',detail=detail)
        batch=self.batch()
        batch['items']=[item('process_memory',1,10000,memory([service('dnsmasq',0),service('network',2048,'partial',2,1),service('other',555)],10)),
            item('process_memory',2,20000,memory([service('network',4096)],20)),
            item('sqm',1,10000,sqm([queue(a,'9007199254740993'),queue(z,'0')],10)),
            item('sqm',2,20000,sqm([queue(a,'9007199254741993'),queue(a,'9007199254742000')],20))]
        self.assertTrue(all(i['status']=='stored' for i in json.loads(self.sql(self.ingest(batch)))['items']))
        def project(stream,selectors,limit=120,extra='',actor=None,error=None):
            prefix=f"set role authenticated;set request.jwt.claim.sub={literal(actor or self.owner)};"
            query=f"select monitor_v2.selected_detail_history({d},{literal(stream)},{literal(json.dumps(selectors))},now()-interval '2 minutes',now()+interval '1 minute',{limit}{extra})"
            result=self.sql(prefix+query,role=False,error=error)
            return json.loads(result) if error is None else None
        r=project('process_memory',['dnsmasq','network'])
        self.assertEqual(r['stream'],'process_memory')
        self.assertEqual(r['selectors'],['dnsmasq','network'])
        first,second=r['rows']
        self.assertEqual(first['selected'][0]['memory_bytes'],0)
        self.assertEqual(first['selected'][1]['memory_state'],'partial')
        self.assertEqual(first['selected'][1]['memory_instances'],1)
        self.assertIsNone(second['selected'][0])
        self.assertEqual(second['selected'][1]['memory_bytes'],4096)
        self.assertEqual([first['detail_source_uptime_s'],second['detail_source_uptime_s']],[10,20])
        self.assertNotIn('other',json.dumps(r));self.assertNotIn('usage_usec',json.dumps(r))
        q=project('sqm',[a,z])
        self.assertEqual(q['stream'],'sqm')
        self.assertEqual(q['rows'][0]['selected'][0]['bytes'],'9007199254740993')
        self.assertEqual(q['rows'][0]['selected'][1]['bytes'],'0')
        self.assertEqual(q['rows'][0]['selected'][0]['bandwidth_bps'],1000000)
        self.assertEqual(q['rows'][0]['selected'][0]['capacity_estimate_bps'],2000000)
        self.assertEqual(q['rows'][1]['selected'],[None,None])
        first=project('process_memory',['network'],1);self.assertTrue(first['has_more'])
        c=first['cursor'];extra=f",{first['revision']},{first['retention_epoch']},{literal(c['at'])},{c['producer']},{c['seq']},{first['generation']}"
        nxt=project('process_memory',['network'],1,extra)
        self.assertFalse(nxt['has_more']);self.assertEqual(nxt['rows'][0]['seq'],2)
        self.assertTrue(project('process_memory',['network'],1,f",{first['revision']},{int(first['retention_epoch'])+1},null,null,null,{first['generation']}")['reset_required'])
        project('process_memory',['network'],1,extra.rsplit(',',1)[0],error='invalid selected')
        for stream,sel,limit in [('process_memory',[],120),('process_memory',['a','b','c'],120),
            ('process_memory',['a','a'],120),('process_memory',['a/b'],120),('process_memory',['.'],120),
            ('process_memory',['a'],241),('sqm',[{**a,'extra':'x'}],120),('cpu',['a'],120)]:
            project(stream,sel,limit,error='invalid selected')
        for name in ('192.0.2.1','sb_secret_fixture','eyJfixture.fixture.fixture',
                     'nxd_'+'0'*64,'NXE_'+'F'*64):
            project('process_memory',[name],error='invalid selected')
        for name in ('192.0.2.1','::1','aa:bb:cc:dd:ee:ff','token:fixture','cookie:'):
            project('sqm',[{**a,'interface':name}],error='invalid selected')
        self.assertEqual(project('process_memory',['dnsmasq'])['selectors'],['dnsmasq'])
        self.assertEqual(project('sqm',[a])['selectors'],[a])
        project('process_memory',['network'],actor=uid(),error='device not owned')
        query=f"select monitor_v2.selected_detail_history({d},'process_memory','[\"network\"]',now()-interval '1 minute',now())"
        self.sql('set role anon;'+query,role=False,error='permission denied')
        self.sql(query,error='permission denied')
        self.sql(f"set role authenticated;set request.jwt.claim.sub={literal(self.owner)};"+query.replace('1 minute','4 days'),role=False,error='invalid history request')
        self.producer=uid();self.confirm(self.prepare())
        self.assertTrue(project('process_memory',['network'],1,extra)['reset_required'])

    def test_package_inventory_diagnostic_owner_claim_receipt_and_withdrawal(self):
        d=literal(self.device)
        job=uid();other=uid()
        request=rpc('request_diagnostic',self.owner,self.device,job,'packages')
        poll=rpc('poll_diagnostic',self.token,self.device,self.boot,self.producer,20000)
        snapshot=dict(status='observed_partial',started_uptime_s=20,finished_uptime_s=21,
                      total_rows=2,rows=[dict(name='busybox',version='1:1.37-r1')])
        self.sql(rpc('request_diagnostic',other,self.device,job,'packages'),error='device not owned')
        created=json.loads(self.sql(request))
        self.assertEqual(created['kind'],'packages')
        self.assertEqual(json.loads(self.sql(request)),created)
        self.sql(rpc('request_diagnostic',self.owner,self.device,job,'system'),error='changed diagnostic request')
        self.sql(rpc('request_diagnostic',self.owner,self.device,uid(),'shell'),error='invalid diagnostic request')
        def batch(id,seq,kind='packages',value=snapshot):
            b=self.batch()
            b['items']=[dict(stream='diagnostics',seq=seq,source_ms=30000,interval_start_ms=None,policy_revision=1,
                             observed_at=None,status='valid',detail=dict(kind=kind,request_id=id,snapshot=value))]
            return b
        unclaimed=batch(job,1)
        self.assertEqual(json.loads(self.sql(self.ingest(unclaimed)))['items'][0]['reason'],'diagnostic_request')
        self.assertEqual(json.loads(self.sql(poll)),{'request':created})
        wrong=batch(job,2,'system',{'status':'unavailable_or_oversize'})
        self.assertEqual(json.loads(self.sql(self.ingest(wrong)))['items'][0]['reason'],'diagnostic_request')
        result=batch(job,3)
        ack=json.loads(self.sql(self.ingest(result)))
        self.assertEqual(ack['items'][0]['status'],'stored')
        self.assertEqual(json.loads(self.sql(self.ingest(result))),ack)
        self.assertEqual(json.loads(self.sql(self.ingest(batch(job,3))))['items'][0]['status'],'duplicate')
        read=rpc('diagnostic_result',self.device,job)
        owner_read=f"set role authenticated;set request.jwt.claim.sub={literal(self.owner)};{read}"
        self.assertEqual(json.loads(self.sql(owner_read,role=False)),result['items'][0]['detail'])
        foreign_read=f"set role authenticated;set request.jwt.claim.sub={literal(other)};{read}"
        self.assertEqual(self.sql(foreign_read,role=False),'')
        self.sql('set role anon;'+read,role=False,error='permission denied')
        self.sql(f"set role authenticated;set request.jwt.claim.sub={literal(self.owner)};{request}",role=False,error='permission denied')
        self.assertEqual(json.loads(self.sql(poll)),{'request':None})
        # Owner withdrawal/cancel before acceptance prevents storing a late capture.
        cancelled=uid();self.sql(rpc('request_diagnostic',self.owner,self.device,cancelled,'packages'))
        self.assertEqual(json.loads(self.sql(poll))['request']['id'],cancelled)
        self.sql(rpc('cancel_diagnostic',self.owner,self.device,cancelled))
        late=batch(cancelled,4)
        self.assertEqual(json.loads(self.sql(self.ingest(late)))['items'][0]['reason'],'diagnostic_request')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.observations o join monitor_v2.producers p on p.id=o.producer_key where p.device_id={d} and o.stream_id=21"),'1')

    def test_diagnostic_cancel_expiry_after_credential_lock_wait(self):
        d=literal(self.device)
        job=uid()
        j=literal(job)
        request=rpc('request_diagnostic',self.owner,self.device,job,'system')
        cancel=rpc('cancel_diagnostic',self.owner,self.device,job)
        self.sql(request)
        self.sql(f"update monitor_v2.diagnostic_requests set expires_at=clock_timestamp()+interval '2 seconds' where device_id={d} and id={j}")
        def wait_past_expiry(app):
            self.assertEqual(self.sql(f"select (a.query_start<r.expires_at)::text from pg_stat_activity a cross join monitor_v2.diagnostic_requests r where a.application_name={literal(app)} and r.device_id={d} and r.id={j}",role=False),'true')
            time.sleep(2.1)
            self.assertEqual(self.sql(f"select (clock_timestamp()>expires_at)::text from monitor_v2.diagnostic_requests where device_id={d} and id={j}"),'true')
        self.race(f"select 1 from monitor_v2.credentials where device_id={d} for update",
                  cancel,error='diagnostic not cancellable',before_release=wait_past_expiry)
        self.assertEqual(self.sql(f"select (cancelled_at is null)::text from monitor_v2.diagnostic_requests where device_id={d} and id={j}"),'true')
        self.sql(f"update monitor_v2.diagnostic_requests set expires_at=clock_timestamp()+interval '10 minutes' where device_id={d} and id={j}")
        self.assertEqual(json.loads(self.sql(cancel)),{'ok':True})
        at=self.sql(f"select cancelled_at::text from monitor_v2.diagnostic_requests where device_id={d} and id={j}")
        self.sql(f"update monitor_v2.diagnostic_requests set expires_at=clock_timestamp()-interval '1 millisecond' where device_id={d} and id={j}")
        self.assertEqual(json.loads(self.sql(cancel)),{'ok':True})
        self.assertEqual(self.sql(f"select cancelled_at::text from monitor_v2.diagnostic_requests where device_id={d} and id={j}"),at)

    def test_recovery_uses_current_rate_window_after_credential_lock_wait(self):
        d=literal(self.device)
        batch=self.batch()
        self.sql(f"update monitor_v2.credentials set window_start=clock_timestamp()-interval '58 seconds',window_count=10 where device_id={d}")
        def wait_past_window(app):
            self.assertEqual(self.sql(f"select (a.query_start<c.window_start+interval '1 minute')::text from pg_stat_activity a cross join monitor_v2.credentials c where a.application_name={literal(app)} and c.device_id={d}",role=False),'true')
            time.sleep(2.1)
            self.assertEqual(self.sql(f"select (clock_timestamp()>window_start+interval '1 minute')::text from monitor_v2.credentials where device_id={d}"),'true')
        _,reply=self.race(f"select 1 from monitor_v2.credentials where device_id={d} for update",
                          self.recover(batch),before_release=wait_past_window)
        result=json.loads(reply)
        self.assertEqual(result,{'schema_version':2,'device_id':self.device,'batch_id':batch['batch_id'],'abandoned':True})
        self.assertEqual(self.sql(f"select window_count from monitor_v2.credentials where device_id={d}"),'1')
        self.assertEqual(json.loads(self.sql(self.recover(batch))),result)
        self.assertEqual(self.sql(f"select window_count from monitor_v2.credentials where device_id={d}"),'1')
        self.assertEqual(self.count('batch_fences',batch),1)
        self.sql(self.ingest(batch),error='batch fenced')
        self.assertEqual(self.count('receipts',batch),0)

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

    def test_scoped_billing_compare_and_swap_and_revision_order(self):
        owner,device=self.owner,self.device
        edit=lambda revision,day,zone,quota,scope:rpc('set_billing_policy',owner,device,revision,day,zone,quota,scope)
        self.assertEqual(json.loads(self.sql(edit(0,8,'Asia/Kolkata',250,'combined')))['revision'],'1')
        # race() completes its first SQL operation in an open transaction,
        # then observes the second operation waiting on a PostgreSQL lock
        # before committing the holder. The shared credential row lock fixes
        # revision allocation in argument order, not process scheduling order.
        # Unrelated scopes may both override the same inherited revision.
        first,second=self.race(edit(1,15,'UTC',100,'wan'),edit(1,25,'America/New_York',75,'usbwan'))
        self.assertEqual([json.loads(first)['revision'],json.loads(second)['revision']],['2','3'])
        # Two conflicting edits of one scope cannot both commit.
        winner,_=self.race(edit(2,16,'UTC',101,'wan'),edit(2,17,'UTC',102,'wan'),error='billing policy revision conflict')
        self.assertEqual(json.loads(winner)['revision'],'4')
        self.assertEqual(json.loads(self.sql(edit(1,9,'Asia/Kolkata',300,'combined')))['revision'],'5')
        for scope,day,quota,revision in [('combined',9,300,'5'),('wan',16,101,'4'),('usbwan',25,75,'3')]:
            data=json.loads(self.sql(f"set role authenticated;set request.jwt.claim.sub={literal(owner)};select monitor_v2.monthly_usage_summary({literal(device)},'billing_cycle',now(),null,{literal(scope)})",role=False))
            self.assertEqual((data['billing_start_day'],data['quota_gb'],data['policy_revision'],data['policy_scope']),(day,quota,revision,scope))
        pinned=json.loads(self.sql(f"select monitor_v2.monthly_usage_summary({literal(device)},'billing_cycle',now(),1,'usbwan')"))
        self.assertEqual((pinned['billing_start_day'],pinned['quota_gb'],pinned['policy_scope']),(8,None,'combined'))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.billing_policies where device_id={literal(device)}"),'5')

    def test_exhausted_device_successor_is_atomic_idempotent_and_never_resurrects(self):
        d,b=literal(self.device),literal(self.boot)
        successor=uid();replacement=uuid.uuid4().hex+uuid.uuid4().hex
        create=rpc('create_successor',self.owner,self.device,1,successor,replacement)
        self.sql(create,error='registration lifetime ceiling not reached')
        batch=self.batch();ack=json.loads(self.sql(self.ingest(batch)))
        self.sql(f"insert into monitor_v2.producers(device_id,boot_id,producer_id) select {d},{b},gen_random_uuid() from generate_series(1,32767)")
        self.sql(rpc('set_billing_policy',self.owner,self.device,0,8,'Asia/Kolkata',250))
        self.sql(rpc('set_billing_policy',self.owner,self.device,1,25,'UTC',75,'usbwan'))
        self.sql(rpc('set_billing_policy',self.owner,self.device,1,15,'Asia/Kolkata',100,'wan'))
        self.sql(rpc('set_alert_rule',self.owner,self.device,'cpu',True,85,5,60,120))
        self.sql(rpc('set_notification_enabled',self.owner,self.device,True))
        self.sql(rpc('create_successor',uid(),self.device,1,successor,replacement),error='device not owned')
        self.sql("update monitor_v2.storage_health set allocated_bytes=335544320")
        self.sql(create,error='registration storage budget hard limit')
        self.sql("update monitor_v2.storage_health set allocated_bytes=0,measured_at=now()")
        first,second=self.race(create,create)
        self.assertEqual(json.loads(first),json.loads(second))
        self.assertEqual(json.loads(first),{'ok':True,'predecessor_id':self.device,'successor_id':successor})
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.devices where owner_id={literal(self.owner)}"),'2')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.producers where device_id={d}"),'32768')
        self.assertEqual(json.loads(self.sql(f"select disposition from monitor_v2.receipts where device_id={d}")),ack)
        self.assertEqual(self.sql(f"select sum(rx_bytes) from monitor_v2.traffic_unallocated where device_id={d}"),'123')
        self.sql(self.ingest(batch),error='invalid credential')
        self.sql(rpc('change_credential',self.owner,self.device,'c'*64),error='retired device cannot reactivate')
        self.sql(rpc('create_successor',self.owner,self.device,1,uid(),'e'*64),error='device already has successor')
        s=literal(successor)
        self.assertEqual(self.sql(f"select string_agg(scope||':'||start_day||':'||timezone||':'||quota_gb,',' order by scope) from monitor_v2.billing_policies where device_id={s}"),'combined:8:Asia/Kolkata:250,usbwan:25:UTC:75,wan:15:Asia/Kolkata:100')
        self.assertEqual(self.sql(f"select enabled from monitor_v2.alert_rules where device_id={s} and metric='cpu'"),'t')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.notification_enabled where device_id in ({d},{s})"),'0')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_unallocated where device_id={s}"),'0')
        old_status=json.loads(self.sql(rpc('registration_status',self.owner,self.device)))
        new_status=json.loads(self.sql(rpc('registration_status',self.owner,successor)))
        self.assertEqual(old_status['successor_id'],successor)
        self.assertTrue(old_status['revoked'])
        self.assertEqual(new_status['predecessor_id'],self.device)
        self.assertEqual(new_status['lifetime_used'],0)
        self.sql(rpc('check_credential',self.token,successor),error='invalid credential')
        new_boot,new_producer=uid(),uid()
        self.sql(rpc('register_producer',replacement,successor,new_boot,new_producer,61000))
        fresh=self.batch();fresh.update(device_id=successor,boot_id=new_boot,producer_id=new_producer)
        fresh['items'][0]['values']['rx_bytes_delta']='321'
        response=json.loads(self.sql(rpc('ingest',replacement,json.dumps(fresh))))
        self.assertEqual(response['items'][0]['status'],'stored')
        self.assertEqual(self.sql(f"select sum(rx_bytes) from monitor_v2.traffic_unallocated where device_id={s}"),'321')
        self.assertEqual(self.sql(f"select sum(rx_bytes) from monitor_v2.traffic_unallocated where device_id={d}"),'123')
        self.sql(rpc('change_credential',self.owner,successor,'f'*64))
        self.sql(create,error='device already has successor')
        self.sql("set role authenticated;select * from monitor_v2.device_successors",role=False,error='permission denied')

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

    def test_packed_boundary_concurrent_scope_merge_preserves_exact_identity(self):
        d=literal(self.device);b=literal(self.boot)
        def store(scope,rx,tx,start=0,seconds=10):
            return f"select monitor_v2.store_boundary({d},{b},{start},'2026-01-01 00:14:55+00','2026-01-01 00:14:55+00'::timestamptz+interval '{seconds} seconds',{seconds*1000},{rx},{tx},{literal(scope)})"
        # Competing scope writes share one interval, but no scope is
        # overwritten or summed. The second writer must actually wait.
        self.race(store('combined','18446744073709551615','0'),store('wan','0','null'))
        self.sql(store('usbwan','null','7'))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_boundary where device_id={d}"),'1')
        self.assertEqual(self.sql(f"select rx_bytes::text,tx_bytes::text,wan_rx_bytes::text,wan_tx_bytes is null,usbwan_rx_bytes is null,usbwan_tx_bytes::text from monitor_v2.traffic_boundary where device_id={d}"),'18446744073709551615|0|0|t|t|7')
        self.race(store('wan','11','2',20000),store('wan','11','2',20000),error='duplicate boundary scope identity')
        self.sql(store('wan','99','2',20000,20),error='duplicate key')
        self.sql(store('usbwan','8','3',20000,20))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_boundary where device_id={d}"),'3')
        self.assertEqual(self.sql(f"select sum(wan_rx_bytes)::text from monitor_v2.traffic_boundary where device_id={d}"),'11')
        # No owner-visible mutation path was introduced by packing.
        self.sql("set role authenticated;"+store('wan','1','1',90000),role=False,error='permission denied')

    def test_packed_bucket_concurrent_scopes_preserve_presence_and_exact_bytes(self):
        d=literal(self.device);b=literal(self.boot)
        start="date_trunc('hour',now())-interval '1 day'"
        def account(scope,rx,tx):
            return f"select monitor_v2.account_traffic({d},{b},0,10000,{rx},{tx},{start},{start}+interval '10 seconds',now(),{literal(scope)})"
        self.race(account('wan','0','null'),account('usbwan','null','18446744073709551615'))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_bucket_sets where device_id={d}"),'1')
        self.assertEqual(self.sql(f"select scope,rx_bytes::text,tx_bytes::text,rx_count,tx_count from monitor_v2.traffic_buckets where device_id={d} order by scope"),'usbwan|0|18446744073709551615|0|1\nwan|0|0|1|0')
        self.assertEqual(self.sql(f"select (combined is null)::text from monitor_v2.traffic_bucket_sets where device_id={d}"),'true')
        for user,n in [(self.owner,2),(uid(),0)]:
            self.assertEqual(self.sql(f"set role authenticated;set request.jwt.claim.sub={literal(user)};select count(*) from monitor_v2.traffic_buckets where device_id={d}",role=False),str(n))
            self.assertEqual(self.sql(f"set role authenticated;set request.jwt.claim.sub={literal(user)};select count(*) from monitor_v2.traffic_bucket_sets where device_id={d}",role=False),str(n//2))
        self.sql("set role authenticated;"+account('combined','1','1'),role=False,error='permission denied')

    def test_dynamic_flat_bucket_codec_preserves_asymmetric_and_equal_metadata(self):
        # Equal/different directional metadata and > uint64 aggregate bytes
        # round-trip through the packed type without precision loss.
        self.assertEqual(self.sql("""with cases as (
          select row(184467440737095516160000::numeric,0::numeric,2,tcount,
             20000::bigint,tduration::bigint,'{[0,20000)}'::int4multirange,wall,
             false,limited)::monitor_v2.bucket_value b
          from unnest(array[0,2]) tcount
          cross join unnest(array[0,20000]) tduration
          cross join unnest(array['{}'::int4multirange,'{[0,20000)}'::int4multirange]) wall
          cross join unnest(array[false,true]) limited
        ) select count(*) from cases where monitor_v2.unpack_scoped_bucket(monitor_v2.pack_scoped_bucket(1,b)) is distinct from b"""),'0')
        d,b=map(literal,(self.device,self.boot))
        scopes=['uplink:'+x*32 for x in 'ab']
        for scope in scopes:
            self.sql(f"insert into monitor_v2.traffic_scope_catalog(device_id,scope,first_received_at) values({d},{literal(scope)},now())")
        start="date_trunc('hour',now())-interval '1 day'"
        def account(scope,rx,tx,offset):
            return f"select monitor_v2.account_traffic({d},{b},{offset},{offset+10000},{rx},{tx},{start}+interval '{offset} milliseconds',{start}+interval '{offset+10000} milliseconds',now(),{literal(scope)})"
        self.race(account(scopes[0],'0','null',0),account(scopes[1],'null','18446744073709551615',0))
        self.sql(account(scopes[0],'null','7',10000))
        self.sql(account(scopes[1],'9','0',10000))
        rows=self.sql(f"select scope,rx_bytes,tx_bytes,rx_count,tx_count,rx_covered_ms,tx_covered_ms,rx_wall,tx_wall from monitor_v2.traffic_buckets where device_id={d} order by scope")
        self.assertEqual(rows,scopes[0]+'|0|7|1|1|10000|10000|{[0,10000)}|{[10000,20000)}\n'+scopes[1]+'|9|18446744073709551615|1|2|10000|20000|{[10000,20000)}|{[0,20000)}')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_bucket_sets where device_id={d}"),'1')

    def test_dynamic_uplink_accounting_replay_coverage_and_calendar_revisions(self):
        d,b=map(literal,(self.device,self.boot))
        ids=['uplink:'+x*32 for x in 'abcd']
        from datetime import timezone
        anchor=datetime.fromisoformat(self.sql(f"select estimated_boot_at from monitor_v2.boot_anchors where device_id={d} and boot_id={b}"))
        # Align a boundary to the reported boot anchor, with synchronized
        # endpoints straddling one quarter-hour. All times in admission window.
        epoch=uid()
        boundary=datetime.fromtimestamp((int(anchor.timestamp())//900+1)*900,timezone.utc)
        # If next quarter-hour is in the future, choose an earlier registered
        # boot with sufficiently large uptime via fixture-only anchor adjustment.
        anchor=boundary-timedelta(seconds=25)
        self.sql(f"update monitor_v2.boot_anchors set estimated_boot_at={literal(anchor.isoformat())}::timestamptz-interval '15 minutes' where device_id={d} and boot_id={b}",role=False)
        anchor-=timedelta(minutes=15)
        boundary-=timedelta(minutes=15)
        def row(idx,rx,tx='0'):
            return dict(ifindex=idx,rx_bytes_delta=str(rx),tx_bytes_delta=str(tx))
        def observation(seq,start,end,expected,observed,rx,tx,clock=True,status=None):
            detail=dict(uplink_scope_ids=expected,uplinks=observed)
            item=dict(stream='traffic',seq=seq,source_ms=end,interval_start_ms=start,policy_revision=1,
                      observed_at=None,status=status or ('valid' if rx is not None and tx is not None else 'partial'),
                      values=dict(rx_bytes_delta=rx,tx_bytes_delta=tx),detail=detail)
            if clock:
                item['observed_at']=(anchor+timedelta(milliseconds=end)).isoformat()
                item['interval_start_at']=(anchor+timedelta(milliseconds=start)).isoformat()
                detail['clock_proof']=dict(start_epoch=epoch,end_epoch=epoch,start_sync_ms=0,end_sync_ms=0)
            return item
        def batch(*items):
            result=self.batch();result['items']=list(items)
            return result
        send=lambda x:json.loads(self.sql(self.ingest(x)))
        first=observation(1,10000,20000,ids,{i:row(n+1,9007199254740993 if n==0 else 1,2) for n,i in enumerate(ids)},'9007199254740996','8')
        second=observation(2,20000,30000,ids,{ids[0]:row(1,7,3),ids[1]:row(2,0,0)},None,None)
        third=observation(3,30000,40000,ids,{ids[2]:row(3,13,1)},None,None,clock=False)
        accepted=batch(first,second,third)
        ack=send(accepted)
        self.assertTrue(all(x['status']=='stored' for x in ack['items']),ack)
        self.assertEqual(send(accepted),ack)
        self.assertEqual(send(batch(second))['items'][0]['status'],'duplicate')
        # A different accounting ID on a previously admitted physical ifindex
        # cannot contribute overlapping bytes, even with null combined totals.
        alias=observation(4,22000,28000,[ids[3],ids[2]],{ids[3]:row(1,99)},None,None)
        self.assertEqual(send(batch(alias))['items'][0]['reason'],'traffic_overlap')
        # Adjacent interval with a changed ifindex is still the same ISP.
        fifth=observation(5,40000,50000,[ids[0],ids[1]],{ids[0]:row(12,5,2),ids[1]:row(2,1,0)},'6','2')
        self.assertEqual(send(batch(fifth))['items'][0]['status'],'stored')
        # Validate exact lower bounds, crossing bytes and uncertain clock data.
        def summary(scope,low=boundary-timedelta(minutes=15),high=boundary+timedelta(minutes=15)):
            return json.loads(self.sql(rpc('traffic_summary',self.device,low.isoformat(),high.isoformat(),scope)))
        self.assertEqual(summary('combined')['rx_bytes_exact'],'9007199254741002')
        self.assertEqual(summary(ids[0])['rx_bytes_exact'],'9007199254741005')
        self.assertEqual(summary(ids[1])['rx_bytes_exact'],'2')
        self.assertEqual(summary(ids[2])['rx_bytes_exact'],'1')
        self.assertEqual(summary(ids[2])['unallocated_all_retained']['rx_bytes'],'13')
        self.assertEqual(summary(ids[0],high=boundary)['rx_possible_additional'],'7')
        self.assertEqual(summary(ids[0],low=boundary)['rx_possible_additional'],'7')
        self.assertEqual(summary('combined')['unallocated_all_retained']['rx_bytes'],None)
        self.assertEqual(summary('wan')['rx_bytes_exact'],None)
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.traffic_scope_catalog where device_id={d}"),'4')
        self.assertEqual(self.sql(f"select cardinality(dynamic_scopes) from monitor_v2.traffic_boundary where device_id={d}"),'2')
        # Policy CAS is scoped, and historical revisions remain selectable.
        edit=lambda rev,day,zone,quota,scope:json.loads(self.sql(rpc('set_billing_policy',self.owner,self.device,rev,day,zone,quota,scope)))
        self.assertEqual(edit(0,8,'Asia/Kolkata',250,'combined')['revision'],'1')
        self.assertEqual(edit(1,31,'America/New_York',75,ids[0])['revision'],'2')
        self.assertEqual(edit(1,15,'UTC',100,ids[1])['revision'],'3')
        self.assertEqual(edit(1,9,'Asia/Kolkata',300,'combined')['revision'],'4')
        pinned=json.loads(self.sql(f"select monitor_v2.monthly_usage_summary({d},'billing_cycle',now(),2,{literal(ids[0])})"))
        self.assertEqual((pinned['billing_start_day'],pinned['timezone'],pinned['quota_gb']),(31,'America/New_York',75))
        self.sql(rpc('set_billing_policy',self.owner,self.device,1,15,'UTC',100,ids[0]),error='revision conflict')
        self.sql(rpc('set_billing_policy',self.owner,self.device,4,8,'UTC',100,'uplink:'+'f'*32),error='unknown traffic scope')
        owner=lambda sql:json.loads(self.sql(f"set role authenticated;set request.jwt.claim.sub={literal(self.owner)};"+sql,role=False))
        p1=owner(f"select monitor_v2.billing_scope_catalog({d},null,2)")
        self.assertEqual([x['scope'] for x in p1['scopes']],ids[:2])
        self.assertEqual([x['configured'] for x in p1['scopes']],[True,True])
        self.assertEqual(p1['next'],ids[1])
        p2=owner(f"select monitor_v2.billing_scope_catalog({d},{literal(p1['next'])},2)")
        self.assertEqual([x['scope'] for x in p2['scopes']],ids[2:])
        self.assertEqual([x['configured'] for x in p2['scopes']],[False,False])
        self.assertTrue(all(x['quota_gb'] is None for x in p2['scopes']))
        self.assertIsNone(p2['next'])
        export=owner(f"select monitor_v2.device_export_page({d},'billing_boundaries')")
        self.assertEqual(export['rows'][0]['dynamic_scopes'][ids[0]],dict(rx_bytes='7',tx_bytes='3'))
        self.assertEqual(len(owner(f"select monitor_v2.device_export_page({d},'billing_scopes')")['rows']),4)
        other=uid()
        self.sql(f"insert into auth.users values({literal(other)})",role=False)
        self.sql(f"set role authenticated;set request.jwt.claim.sub={literal(other)};select monitor_v2.billing_scope_catalog({d})",role=False,error='device not owned')
        self.sql(f"select monitor_v2.billing_scope_catalog({d})",error='permission denied')
        # A fresh producer must not reuse a historical membership snapshot.
        new=uid();self.confirm(self.prepare(producer=new),producer=new)
        unknown=owner(f"select monitor_v2.billing_scope_catalog({d})")
        self.assertIsNone(unknown['reported_membership'])
        self.assertTrue(all(x['configured'] is None for x in unknown['scopes']))
        # Direct malformed batches independently rejected by the SQL boundary.
        for detail,values in [
            (dict(uplink_scope_ids=[ids[0],ids[0]],uplinks={}),dict(rx_bytes_delta=None,tx_bytes_delta=None)),
            (dict(uplink_scope_ids=ids,uplinks={ids[0]:row(1,1),ids[1]:row(1,2)}),dict(rx_bytes_delta=None,tx_bytes_delta=None)),
            (dict(uplink_scope_ids=ids,uplinks={ids[0]:row(1,1)}),dict(rx_bytes_delta='1',tx_bytes_delta='0')),
            (dict(uplink_scope_ids=ids,uplinks={ids[0]:row(1,1), 'wan':row(2,2)}),dict(rx_bytes_delta=None,tx_bytes_delta=None)),
        ]:
            invalid=observation(6,50000,60000,ids,{},None,None,clock=False)
            invalid['detail']=detail;invalid['values']=values
            self.sql(self.ingest(batch(invalid)),error='uplink' if 'uplink_scope_ids' in detail and len(detail['uplink_scope_ids'])==2 or 'wan' in detail['uplinks'] or len(detail['uplinks'])==2 else 'aggregate differs')
        # No fabricated zero when the last configured uplink is removed.
        empty=observation(1,50000,60000,[],{},None,None,clock=False)
        latest=batch(empty);latest['producer_id']=new
        self.sql(f"update monitor_v2.credentials set window_count=0 where device_id={d}",role=False)
        self.assertEqual(send(latest)['items'][0]['status'],'stored')
        removed=owner(f"select monitor_v2.billing_scope_catalog({d})")
        self.assertEqual(removed['reported_membership']['scope_ids'],[])
        self.assertTrue(all(x['configured'] is False for x in removed['scopes']))

    def test_alert_parity_multiple_rules_strict_boundaries_and_cooldown(self):
        d=literal(self.device)
        a,b=uid(),uid()
        def rule(rid,metric,operator,threshold,margin,duration=0,gap=120,cooldown=0,owner=None):
            return rpc('set_alert_rule',owner or self.owner,self.device,metric,True,threshold,margin,duration,gap,rid,operator,cooldown)
        self.sql(rule(a,'mem_available_kb','lt',100000,10000,cooldown=30))
        self.sql(rule(b,'mem_available_kb','gt',200000,10000))
        self.assertEqual(json.loads(self.sql(rule(a,'mem_available_kb','lt',100000,10000,cooldown=30)))['rule_id'],a)
        self.sql(rule(a,'temperature','gt',80,5),error='metric is immutable')
        self.sql(rule(uid(),'cpu','gt',80,5,owner=uid()),error='device not owned')
        def send(seq,src,avail,status='valid',policy=1):
            batch=self.batch();batch['sent_uptime_ms']=max(61000,src)
            batch['items']=[dict(stream='memory',seq=seq,source_ms=src,interval_start_ms=None,policy_revision=policy,observed_at=None,status=status,values=dict(mem_total_kb=444272 if avail is not None else None,mem_available_kb=avail))]
            self.sql(f"update monitor_v2.credentials set window_count=0 where device_id={d}")
            ack=json.loads(self.sql(self.ingest(batch)));self.assertEqual(ack['items'][0]['status'],'stored')
            return batch,ack
        def count(rid,opened=True):
            return int(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={d} and rule_id={literal(rid)}"+(" and resolved_at is null" if opened else "")))
        send(1,10000,100000);self.assertEqual(count(a),0)
        first,ack=send(2,20000,90000);self.assertEqual(count(a),1)
        self.assertEqual(json.loads(self.sql(self.ingest(first))),ack)
        send(3,30000,None,'unavailable');self.assertEqual(count(a),1)
        send(4,40000,110000);self.assertEqual(count(a),0)
        send(5,45000,90000);self.assertEqual(count(a),0)
        send(6,50000,90000);self.assertEqual(count(a),1)
        send(7,60000,220000);self.assertEqual((count(a),count(b)),(0,1))
        send(8,61000,190000);self.assertEqual(count(b),0)
        self.assertEqual((count(a,False),count(b,False)),(2,1))
        send(9,62000,210000);self.assertEqual(count(b),1)
        self.sql(rpc('delete_alert_rule',uid(),self.device,b),error='device not owned')
        self.sql(rpc('delete_alert_rule',self.owner,self.device,b));self.assertEqual(count(b),0)
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_rules where device_id={d}"),'1')
        # Preserve a full-day sustain and week-long cooldown without converting units.
        self.sql(rule(uid(),'cpu','gt',80,5,86400,10800,604800))
        self.sql(rule(uid(),'cpu','gt',80,5,86401,10800,604800),error='check constraint')
        # Explicit cap, idempotent retries, no implicit overwrites.
        for _ in range(62):self.sql(rule(uid(),'cpu','gt',80,5))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_rules where device_id={d}"),'64')
        self.sql(rule(uid(),'cpu','gt',80,5),error='alert rule quota')

    def test_zero_cooldown_reopens_after_backward_observation_clock(self):
        d=literal(self.device)
        rid=uid()
        self.sql(rpc('set_alert_rule',self.owner,self.device,'mem_available_kb',True,100000,10000,0,120,rid,'lt',0))
        anchor=datetime.fromisoformat(self.sql("select clock_timestamp()::text"))
        def send(seq,source,available,offset):
            batch=self.batch()
            batch['items']=[dict(stream='memory',seq=seq,source_ms=source,interval_start_ms=None,
                policy_revision=1,observed_at=(anchor+timedelta(seconds=offset)).isoformat(),status='valid',
                values=dict(mem_total_kb=444272,mem_available_kb=available))]
            self.sql(f"update monitor_v2.credentials set window_count=0 where device_id={d}")
            self.assertEqual(json.loads(self.sql(self.ingest(batch)))['items'][0]['status'],'stored')
            return self.sql(f"select effective_at::text from monitor_v2.observations o join monitor_v2.producers p on p.id=o.producer_key where p.device_id={d} and o.stream_id=2 and o.seq={seq}")
        first=send(1,10000,90000,-10)
        send(2,20000,120000,-5)
        third=send(3,30000,90000,-30)
        self.assertLess(datetime.fromisoformat(third),datetime.fromisoformat(first))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={d} and rule_id={literal(rid)}"),'2')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={d} and rule_id={literal(rid)} and resolved_at is null"),'1')

    def test_alert_parity_reachability_loss_latency_psi_and_conntrack(self):
        d=literal(self.device)
        metrics={'latency_ms':(50,10),'loss_pct':(50,10),'memory_psi_full_avg10':(5,1),'conntrack_pct':(80,5)}
        for metric,(threshold,margin) in metrics.items():
            self.sql(rpc('set_alert_rule',self.owner,self.device,metric,True,threshold,margin,0,120,uid(),'gt',0))
        def point(stream,seq,src,detail,status='partial',policy=1):
            return dict(stream=stream,seq=seq,source_ms=src,interval_start_ms=None,policy_revision=policy,observed_at=None,status=status,detail=detail)
        def send(*items,age=0):
            batch=self.batch();batch['items']=list(items);batch['sent_uptime_ms']=max(61000,max(i['source_ms'] for i in items)+age)
            self.sql(f"update monitor_v2.credentials set window_count=0 where device_id={d}")
            ack=json.loads(self.sql(self.ingest(batch)));self.assertTrue(all(i['status']=='stored' for i in ack['items']),ack)
            return batch,ack
        def probe(available,reachable=None,loss=None,latency=None):
            p=dict(available=available,observation_uptime_s=10)
            if reachable is not None:p['reachable']=reachable
            if loss is not None:p['loss_pct']=loss
            if latency is not None:p['latency_ms']=latency
            return p
        def connectivity(seq,src,v4,v6,dns,policy=1):
            return point('connectivity',seq,src,dict(connectivity=dict(ipv4=v4,ipv6=v6,dns=dns),connectivity_uptime_s=src/1000),policy=policy)
        def state():
            raw=self.sql(f"select coalesce(jsonb_agg(metric order by metric),'[]') from monitor_v2.alert_incidents where device_id={d} and resolved_at is null")
            return set(json.loads(raw))
        fail=probe(True,False,100);ok=probe(True,True,0,0);unknown=probe(False)
        send(connectivity(1,10000,fail,fail,fail));self.assertEqual(state(),{'loss_pct'})
        send(connectivity(2,20000,unknown,fail,fail));self.assertEqual(state(),{'loss_pct','reachability_ipv6','reachability_dns'})
        send(connectivity(3,30000,fail,unknown,ok));self.assertEqual(state(),{'loss_pct','reachability_ipv6'})
        send(connectivity(4,40000,fail,ok,ok));self.assertEqual(state(),{'loss_pct','reachability_ipv4'})
        send(connectivity(5,50000,ok,ok,ok));self.assertEqual(state(),set())
        slow=probe(True,True,0,65)
        send(connectivity(6,55000,slow,ok,ok));self.assertEqual(state(),{'latency_ms'})
        send(connectivity(7,60000,fail,ok,ok));self.assertEqual(state(),{'latency_ms','loss_pct'})
        send(connectivity(8,61000,ok,ok,ok));self.assertEqual(state(),set())
        send(point('pressure',1,20000,dict(memory_activity=dict(psi=[dict(resource='memory',scope='full',avg10=6)]))),
             point('conntrack',1,20000,dict(firewall=dict(conntrack_count=90,conntrack_max=100))))
        self.assertEqual(state(),{'memory_psi_full_avg10','conntrack_pct'})
        send(point('pressure',2,30000,dict(memory_activity=dict(psi=[dict(resource='memory',scope='full',avg10=None)]))),
             point('conntrack',2,30000,dict(firewall=dict(conntrack_count=0,conntrack_max=0))))
        self.assertEqual(state(),{'memory_psi_full_avg10','conntrack_pct'})
        send(point('pressure',3,40000,dict(memory_activity=dict(psi=[dict(resource='memory',scope='full',avg10=0)]))),
             point('conntrack',3,40000,dict(firewall=dict(conntrack_count=0,conntrack_max=100))))
        self.assertEqual(state(),set())
        # A changed policy resets continuity; unsupported probes are never failures.
        send(connectivity(9,62000,fail,unknown,unknown))
        send(connectivity(10,63000,fail,unknown,unknown,2));self.assertEqual(state(),{'loss_pct'})
        send(connectivity(11,64000,fail,unknown,unknown,2));self.assertEqual(state(),{'loss_pct','reachability_ipv4'})
        send(connectivity(12,65000,ok,unknown,unknown,2));self.assertEqual(state(),set())

    def test_alert_parity_boot_and_kernel_events_are_durable_and_consent_scoped(self):
        d,b=map(literal,(self.device,self.boot))
        self.sql(rpc('set_notification_enabled',self.owner,self.device,True))
        def count(metric):
            return int(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={d} and metric={literal(metric)}"))
        def point(seq,src,service,message,stream='critical'):
            return dict(stream=stream,seq=seq,source_ms=src,policy_revision=1,interval_start_ms=None,observed_at=None,status='valid',detail=dict(severity=3 if stream=='critical' else 5,service=service,message=message,count=1))
        def send(*items,boot=None,producer=None):
            batch=self.batch();batch['items']=list(items)
            batch['boot_id']=boot or self.boot;batch['producer_id']=producer or self.producer
            batch['sent_uptime_ms']=max(61000,max(i['source_ms'] for i in items))
            self.sql(f"update monitor_v2.credentials set window_count=0 where device_id={d}")
            ack=json.loads(self.sql(self.ingest(batch)));self.assertTrue(all(i['status']=='stored' for i in ack['items']),ack)
            return batch,ack
        self.assertEqual(count('reboot'),0)
        first,ack=send(point(1,10000,'kernel','Out of memory: Killed process 42'),
                       point(2,20000,'kernel','page allocation failure: order:2',stream='logs'),
                       point(3,30000,'daemon','ath11k firmware crashed'),
                       point(4,40000,'kernel','ath11k [address] firmware crashed'))
        self.assertEqual([count(x) for x in ('oom','allocation_failure','ath11k')],[1,1,1])
        self.assertEqual(json.loads(self.sql(self.ingest(first))),ack)
        self.assertEqual(self.sql(f"select event_flags from monitor_v2.boot_anchors where device_id={d} and boot_id={b}"),'7')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={d} and event_boot_id={b} and event_time_quality='estimated' and opened_at=resolved_at"),'3')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.notification_outbox where device_id={d}"),'3')
        send(point(5,50000,'kernel','invoked oom-killer'))
        self.assertEqual(count('oom'),1)
        # Remove a retained event as the ordinary retention sweep would;
        # boot flags remain and prevent a recreated/renotified event.
        self.sql(f"delete from monitor_v2.alert_incidents where device_id={d} and metric='oom'")
        send(point(6,60000,'kernel','Out of memory: Killed process 43'))
        self.assertEqual(count('oom'),0)
        same=uid();self.sql(f"update monitor_v2.credentials set window_count=0 where device_id={d}")
        self.confirm(self.prepare(producer=same),producer=same)
        self.assertEqual(count('reboot'),0)
        newboot,newproducer=uid(),uid()
        self.sql(f"update monitor_v2.credentials set window_count=0 where device_id={d}")
        self.confirm(self.prepare(boot=newboot,producer=newproducer),boot=newboot,producer=newproducer)
        self.assertEqual(count('reboot'),1)
        self.assertEqual(self.sql(f"select event_time_quality from monitor_v2.alert_incidents where device_id={d} and metric='reboot'"),'receipt_inferred')
        # New boot has independent event bits. Explicit allocation failure
        # alone cannot create an OOM event. Consent-off suppresses sends.
        self.sql(rpc('set_notification_enabled',self.owner,self.device,False))
        send(point(1,10000,'kernel','page allocation failure: order:0'),boot=newboot,producer=newproducer)
        self.assertEqual((count('allocation_failure'),count('oom')),(2,0))
        send(point(2,20000,'kernel','Out of memory: Killed process 2'),boot=newboot,producer=newproducer)
        self.assertEqual(count('oom'),1)
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.notification_outbox where device_id={d}"),'0')
        self.sql(rpc('set_notification_enabled',self.owner,self.device,True))
        # Prior boot's late accepted observation cannot duplicate an event.
        send(point(7,61000,'kernel','ath11k restart'),boot=self.boot,producer=self.producer)
        self.assertEqual(count('ath11k'),1)
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.notification_outbox where device_id={d}"),'0')

    def test_alert_parity_quota_exact_lower_bound_and_cycle_changes(self):
        d,b=map(literal,(self.device,self.boot))
        scope='uplink:'+'a'*32;other='uplink:'+'b'*32
        self.sql(f"insert into monitor_v2.traffic_scope_catalog(device_id,scope,first_received_at) values({d},{literal(scope)},now()),({d},{literal(other)},now())")
        def policy(rev,day,zone,quota,which):
            return json.loads(self.sql(f"select monitor_v2.set_billing_policy({literal(self.owner)},{d},{rev},{day},{literal(zone)},{quota if quota is not None else 'null'},{literal(which)})"))
        # Stable UTC calendar and fixed reference time on the 20th of
        # the current month. Policy effective_at must precede reference.
        reference="now()+interval '1 second'"
        bounds=json.loads(self.sql(f"select monitor_v2.billing_bounds({reference},8,'UTC')"))
        start=literal(bounds['start_at']);end=literal(bounds['end_at'])
        reference="now()+interval '1 second'"
        rev1=policy(0,8,'UTC',1,'combined')['revision']
        rev2=policy(rev1,8,'UTC',1,scope)['revision']
        def account(which,offset,rx,tx,wall):
            self.sql(f"select monitor_v2.account_traffic({d},{b},{offset},{offset+10000},{rx},{tx},{wall},{wall}+interval '10 seconds',now(),{literal(which)})")
        # Use complete wall intervals in the selected current cycle, plus
        # uncertainty (unallocated) and an ambiguous cycle crossing.
        wall=f"({start}::timestamptz+interval '2 hours 10 seconds')"
        account('combined',0,600000000,400000000,wall)
        account(scope,0,600000000,400000000,wall)
        account(other,0,900000000,200000000,wall)
        self.sql(f"select monitor_v2.account_traffic({d},{b},10000,20000,10000000000,0,null,null,now(),{literal(scope)})")
        self.sql(f"select monitor_v2.store_boundary({d},{b},20000,{start}::timestamptz-interval '5 seconds',{start}::timestamptz+interval '5 seconds',10000,10000000000,0,{literal(scope)})")
        def evaluate(ref=reference):
            self.sql(f"select monitor_v2.maintain_quota_alerts({d},{ref})")
        def active():
            return json.loads(self.sql(f"select coalesce(jsonb_object_agg(billing_scope,jsonb_build_array(quota_lower_bound_bytes,quota_limit_bytes,quota_policy_revision)),'{{}}') from monitor_v2.alert_incidents where device_id={d} and metric='billing_quota' and resolved_at is null"))
        evaluate()
        self.assertEqual(active(),{'combined':['1000000000','1000000000',rev1],scope:['1000000000','1000000000',rev2]})
        evaluate();self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={d} and metric='billing_quota'"),'2')
        # Independent quota is not inherited by another scope. Prove
        # exact >2^53 byte totals without any JS number conversion.
        rev3=policy(rev1,8,'UTC',1,other)['revision']
        account(other,30000,9007199254740993,0,f"({start}::timestamptz+interval '3 hours')")
        evaluate();self.assertEqual(active()[other],['9007200354740993','1000000000',rev3])
        # Raising only one limit closes that scoped breach; combined
        # and other scope remain independent.
        rev4=policy(rev2,8,'UTC',2,scope)['revision']
        evaluate();self.assertNotIn(scope,active());self.assertEqual(set(active()),{'combined',other})
        rev5=policy(rev4,8,'UTC',1,scope)['revision']
        evaluate();self.assertEqual(active()[scope],['1000000000','1000000000',rev5])
        # Retained proof survives absent raw data or a missing bucket
        # without inventing zero/recovery. Simulate an incomplete ledger.
        self.sql(f"delete from monitor_v2.traffic_bucket_sets where device_id={d}")
        evaluate();self.assertEqual(active()[scope],['1000000000','1000000000',rev5])
        # New cycle does not inherit prior evidence.
        evaluate(f"{end}::timestamptz+interval '1 second'")
        self.assertEqual(active(),{})
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={d} and metric='billing_quota' and quota_lower_bound_bytes='9007200354740993'"),'1')

    def test_beta_database_native_maintenance_isolated(self):
        # Direct database execution is the supported Preview scheduling path.
        # Two disposable DBs use identical schema but independent data/cursors.
        beta,prod='ch35_beta','ch35_prod'
        def q(db,sql,role='service_role',error=None):
            result=subprocess.run(self.command[:-1]+[db,'-c',('set role '+role+';' if role else '')+sql],
                                  env=self.env,capture_output=True,text=True,timeout=30)
            if error is not None:
                self.assertTrue(result.returncode and error in result.stderr,result.stderr)
            else:
                self.assertEqual(result.returncode,0,result.stderr)
            return result.stdout.strip()
        d,o,b=map(literal,(self.device,self.owner,self.boot))
        try:
            for db in (beta,prod):
                self.sql('create database '+db,role=False)
                q(db,"create schema auth;create table auth.users(id uuid primary key);"
                     "create function auth.uid() returns uuid language sql stable as "
                     "$$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;"
                     "grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;"
                     f"insert into auth.users values({o})",None)
                for name in SCHEMA:
                    subprocess.run(self.command[:-1]+[db,'-f',str(self.schema_dir/f'compact-{name}.sql')],
                                   env=self.env,check=True,capture_output=True,timeout=30)
                q(db,f"insert into monitor_v2.devices values({d},{o},'fixture');"
                     f"insert into monitor_v2.credentials(device_id,token_hash) values({d},{literal(self.token)})",None)
                ch=json.loads(q(db,self.prepare_query()))['challenge']
                q(db,self.confirm_query(ch))
                ack=json.loads(q(db,self.ingest(self.batch())))
                self.assertEqual(ack['items'][0]['status'],'stored')
            for role in ('anon','authenticated'):
                q(beta,'select monitor_v2.maintenance()',role,error='permission denied')
            read="select monitor_v2.resource_usage()"
            before=json.loads(q(prod,read))
            self.assertIsNone(before['last_maintenance_at'])
            totals="select sum(rx_bytes)::text from monitor_v2.traffic_unallocated where scope='combined'"
            beta_total=q(beta,totals)
            q(beta,"update monitor_v2.receipts set received_at=now()-interval '4 days'",None)
            result=json.loads(q(beta,'select monitor_v2.maintenance()'))
            self.assertFalse(result['busy'])
            self.assertEqual(result['device_id'],self.device)
            self.assertEqual(result['reclaim']['observations'],1)
            self.assertEqual(q(beta,totals),beta_total)
            self.assertEqual(q(beta,'select count(*) from monitor_v2.observations'),'0')
            self.assertEqual(q(prod,'select count(*) from monitor_v2.observations'),'1')
            self.assertIsNotNone(json.loads(q(beta,read))['last_maintenance_at'])
            after=json.loads(q(prod,read))
            for key in ('last_maintenance_at','allocation_measured_at','v2_allocated_bytes'):
                self.assertEqual(after[key],before[key])
            self.assertEqual(q(beta,'select count(*) from monitor_v2.notification_outbox'),'0')
        finally:
            for db in (prod,beta):
                self.sql('drop database if exists '+db,role=False)

    def test_maintenance_quota_uses_policy_committed_while_waiting(self):
        d,b,owner=map(literal,(self.device,self.boot,self.owner))
        self.sql(f"select monitor_v2.set_billing_policy({owner},{d},0,8,'UTC',1)")
        self.sql(rpc('set_notification_enabled',self.owner,self.device,True))
        bounds=json.loads(self.sql("select monitor_v2.billing_bounds(now(),8,'UTC')"))
        start=literal(bounds['start_at'])
        wall=f"({start}::timestamptz+interval '1 second')"
        self.sql(f"select monitor_v2.account_traffic({d},{b},0,10000,1000000000,0,{wall},{wall}+interval '10 seconds',now(),'combined')")
        self.sql(f"update monitor_v2.maintenance_cursor set last_device=(select device_id from monitor_v2.credentials where device_id<{d} order by device_id desc limit 1),last_run_at=clock_timestamp() where singleton")
        # A relation lock blocks credential selection even though the
        # maintenance row-lock scan uses SKIP LOCKED. Publish the removal
        # only after maintenance has entered its actual lock wait.
        started=[]
        def waiting(app):
            started.append(self.sql(f"select query_start::text from pg_stat_activity where application_name={literal(app)}",role=False))
        self.race('lock table monitor_v2.credentials in access exclusive mode',
                  'select monitor_v2.maintenance()',before_release=waiting,
                  after_wait_sql=f"select monitor_v2.set_billing_policy({owner},{d},1,8,'UTC',null)")
        self.assertEqual(self.sql(f"select last_device::text from monitor_v2.maintenance_cursor where singleton"),self.device)
        self.assertEqual(self.sql(f"select (effective_at>{literal(started[0])}::timestamptz and quota_gb is null)::text from monitor_v2.billing_policies where device_id={d} and revision=2"),'true')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={d} and metric='billing_quota'"),'0')
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.notification_outbox n join monitor_v2.alert_incidents a on (a.device_id,a.id)=(n.device_id,n.incident_id) where n.device_id={d} and a.metric='billing_quota'"),'0')
        # Negative control: the old statement-start reference sees the
        # superseded threshold and would have opened a false incident.
        self.sql(f"select monitor_v2.maintain_quota_alerts({d},{literal(started[0])})")
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.alert_incidents where device_id={d} and metric='billing_quota'"),'1')

    def test_legacy_archive_owner_binding_and_erasure(self):
        d,owner,archive=map(literal,(self.device,self.owner,uid()))
        source=d
        self.sql(f"insert into monitor_v2.legacy_archives values({d},{archive},{owner},{literal(uid())},now(),123,repeat('a',64))",error='check constraint')
        self.sql(f"insert into monitor_v2.legacy_archives values({d},{archive},{owner},{source},now(),123,repeat('a',64))")
        read=f"select monitor_v2.legacy_archive_access({owner},{d},{archive})"
        binding=json.loads(self.sql(read))
        self.assertEqual(binding['v2_device_id'],self.device)
        self.assertEqual(binding['manifest_bytes'],123)
        self.sql(f"select monitor_v2.legacy_archive_access({literal(uid())},{d},{archive})",error='device not owned')
        self.assertEqual(self.sql(f"select monitor_v2.legacy_archive_access({owner},{d},{literal(uid())})"),'')
        self.sql(f"update monitor_v2.legacy_archives set manifest_bytes=124 where v2_device_id={d}",error='permission denied')
        self.sql(f"set role authenticated;{read}",role=False,error='permission denied')
        self.sql("set role anon;select * from monitor_v2.legacy_archives",role=False,error='permission denied')
        # Changing the owner cannot transfer access to an archive of the
        # original owner. Restore fixture ownership before erase tests.
        foreign=literal(uid())
        self.sql(f"insert into auth.users values({foreign});update monitor_v2.devices set owner_id={foreign} where id={d}",role=False)
        self.sql(read,error='device not owned')
        self.assertEqual(self.sql(f"select monitor_v2.legacy_archive_access({foreign},{d},{archive})"),'')
        self.sql(f"update monitor_v2.devices set owner_id={owner} where id={d}",role=False)
        i=json.loads(self.sql(rpc('prepare_history_erase',self.owner,self.device)))
        self.sql(rpc('confirm_history_erase',self.owner,self.device,i['challenge'],i['revision']))
        self.assertEqual(json.loads(self.sql(read)),binding)
        i=json.loads(self.sql(rpc('prepare_device_erase',self.owner,self.device)))
        self.sql(rpc('confirm_device_erase',self.owner,self.device,i['challenge'],i['revision']))
        self.assertEqual(self.sql(f"select count(*) from monitor_v2.legacy_archives where v2_device_id={d}"),'0')
        self.sql(read,error='device not owned')

    def test_exposed_schema_has_only_reviewed_owner_read_privileges(self):
        # Audit the actual catalog, not SQL text or a few representative RPCs.
        tables=json.loads(self.sql("""select jsonb_agg(jsonb_build_object(
          'name',c.relname,'rls',c.relrowsecurity or (c.relname='traffic_buckets' and c.relkind='v' and coalesce(c.reloptions @> array['security_invoker=true'],false)),
          'anon',has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
                 or has_any_column_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,REFERENCES'),
          'owner_read',has_table_privilege('authenticated',c.oid,'SELECT') or has_any_column_privilege('authenticated',c.oid,'SELECT'),
          'owner_write',has_table_privilege('authenticated',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
                 or has_any_column_privilege('authenticated',c.oid,'INSERT,UPDATE,REFERENCES')))
          from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='monitor_v2' and c.relkind in ('r','p','v','m','f')"""))
        self.assertTrue(all(t['rls'] and not t['anon'] and not t['owner_write'] for t in tables),tables)
        self.assertEqual({t['name'] for t in tables if t['owner_read']},{
            'devices','producers','receipts','observations','observation_blocks','structural_versions',
            'traffic_intervals','traffic_buckets','traffic_bucket_sets','traffic_boundary','traffic_unallocated','billing_policies','traffic_scope_catalog',
            'device_live','collector_latest','structural_latest','diagnostic_requests','metric_rollups',
            'alert_rules','alert_incidents','client_names'})
        functions=json.loads(self.sql("""select jsonb_agg(jsonb_build_object(
          'name',p.proname,'signature',oidvectortypes(p.proargtypes),'definer',p.prosecdef,
          'fixed_path',coalesce(p.proconfig @> array['search_path=pg_catalog'],false),
          'public',exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE'),
          'anon',has_function_privilege('anon',p.oid,'EXECUTE'),
          'service',has_function_privilege('service_role',p.oid,'EXECUTE'),
          'owner',has_function_privilege('authenticated',p.oid,'EXECUTE')))
          from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='monitor_v2'"""))
        self.assertTrue(all(f['fixed_path'] and not f['anon'] and not f['public'] for f in functions),functions)
        # The owner- and generation-fenced device erase and owner overview
        # are the only reviewed elevations. No arbitrary overload is allowed.
        definers=[f for f in functions if f['definer']]
        self.assertEqual(sorted((f['name'],f['signature'],f['owner'],f['service']) for f in definers),
                         [('confirm_device_erase','uuid, uuid, uuid, bigint',False,True),('owner_overview','uuid',True,False)])
        self.assertEqual({f['name'] for f in functions if f['owner']},{
            'stream_code','stream_name','tier_span','tier_bucket_end','tier_cutoff','billing_bounds',
            'traffic_summary','monthly_usage_summary','daily_usage_history','traffic_scope_known','billing_scope_catalog','owner_overview','current_structure','diagnostic_status',
            'raw_history','rollup_history','observation_detail','diagnostic_result','device_export_page','selected_detail_history'})
        projection=[f for f in functions if f['name']=='selected_detail_history']
        self.assertEqual([(f['signature'],f['definer'],f['owner'],f['service']) for f in projection],
            [('uuid, text, jsonb, timestamp with time zone, timestamp with time zone, integer, bigint, bigint, timestamp with time zone, bigint, bigint, bigint',False,True,False)])
        discovery=[f for f in functions if f['name']=='billing_scope_catalog']
        self.assertEqual([(f['signature'],f['definer'],f['owner'],f['service']) for f in discovery],
                         [('uuid, text, integer',False,True,False)])
        self.assertEqual(self.sql("select has_table_privilege('service_role','monitor_v2.traffic_scope_catalog','UPDATE,DELETE,TRUNCATE')"),'f')
        daily=[f for f in functions if f['name']=='daily_usage_history']
        self.assertEqual([(f['signature'],f['definer'],f['owner'],f['service']) for f in daily],
                         [('uuid, date, date, text, text',False,True,True)])
        exports=[f for f in functions if f['name']=='device_export_page']
        self.assertEqual([(f['signature'],f['definer'],f['owner'],f['service']) for f in exports],
                         [('uuid, text, jsonb, jsonb, integer',False,True,False)])
        self.assertEqual(self.sql("select has_schema_privilege('anon','monitor_v2','USAGE'),has_schema_privilege('authenticated','monitor_v2','CREATE')"),'f|f')
        self.assertEqual(self.sql("""select has_column_privilege('authenticated','monitor_v2.receipts','fingerprint','SELECT'),
            has_column_privilege('authenticated','monitor_v2.receipts','disposition','SELECT'),
            has_column_privilege('authenticated','monitor_v2.observations','fingerprint','SELECT'),
            has_column_privilege('authenticated','monitor_v2.structural_versions','fingerprint','SELECT')"""),'f|f|f|f')
        self.assertEqual(self.sql("""select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='monitor_v2' and c.relkind='S' and
          (has_sequence_privilege('anon',c.oid,'USAGE,SELECT,UPDATE') or has_sequence_privilege('authenticated',c.oid,'USAGE,SELECT,UPDATE'))"""),'0')

    def test_permissive_default_grants_do_not_expose_identity_sequences(self):
        # Use a second disposable socket-only cluster, never a hosted project.
        # Keep the ordinary fixture and benchmark defaults unchanged.
        class PermissiveSchema(PostgreSQLRaces):
            permissive_defaults = True

        def acl_snapshot(fixture):
            return json.loads(fixture.sql("""select jsonb_build_object(
              'relations',(select jsonb_object_agg(c.relname,c.relacl::text)
                from pg_class c join pg_namespace n on n.oid=c.relnamespace
                where n.nspname='monitor_v2' and c.relkind in ('r','p','v','m','f')),
              'columns',(select jsonb_object_agg(c.relname||'.'||a.attname,a.attacl::text)
                from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace
                where n.nspname='monitor_v2' and a.attacl is not null),
              'routines',(select jsonb_object_agg(p.oid::regprocedure::text,p.proacl::text)
                from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='monitor_v2'))""",role=False))

        fixture=PermissiveSchema('test_exposed_schema_has_only_reviewed_owner_read_privileges')
        try:
            PermissiveSchema.setUpClass()
            fixture.setUp()
            fixture.test_exposed_schema_has_only_reviewed_owner_read_privileges()
            # Default ACL entries can have a different serialization order,
            # so compare effective privilege sets rather than ACL array order.
            def normalized(snapshot):
                return {kind:{name:sorted(acl.strip('{}').split(',')) if acl else []
                              for name,acl in entries.items()} for kind,entries in snapshot.items()}
            self.assertEqual(normalized(acl_snapshot(self)),normalized(acl_snapshot(fixture)))
            seqs=json.loads(fixture.sql("""select jsonb_object_agg(c.relname,jsonb_build_array(
              has_sequence_privilege('anon',c.oid,'USAGE,SELECT,UPDATE'),
              has_sequence_privilege('authenticated',c.oid,'USAGE,SELECT,UPDATE'),
              has_sequence_privilege('service_role',c.oid,'USAGE'),
              has_sequence_privilege('service_role',c.oid,'SELECT'),
              has_sequence_privilege('service_role',c.oid,'UPDATE')))
              from pg_class c join pg_namespace n on n.oid=c.relnamespace
              where n.nspname='monitor_v2' and c.relkind='S'""",role=False))
            self.assertEqual(seqs,{name:[False,False,True,True,False] for name in (
                'boot_anchors_boot_key_seq','producers_id_seq','receipts_id_seq',
                'structural_versions_id_seq','traffic_scope_catalog_scope_key_seq')})
            scope='uplink:'+'a'*32
            batch=fixture.batch()
            batch['items'][0]['detail']={'uplink_scope_ids':[scope],'uplinks':{
                scope:{'ifindex':1,'rx_bytes_delta':'123','tx_bytes_delta':'7'}}}
            ack=json.loads(fixture.sql(fixture.ingest(batch)))
            self.assertEqual(ack['items'][0]['status'],'stored')
            self.assertEqual(json.loads(fixture.sql(fixture.ingest(batch))),ack)
            d=literal(fixture.device)
            self.assertEqual(fixture.sql(f"select count(*) from monitor_v2.traffic_scope_catalog where device_id={d}"),'1')
            self.assertEqual(fixture.sql(f"select sum(rx_bytes)::text from monitor_v2.traffic_unallocated where device_id={d} and scope={literal(scope)}"),'123')
            # The existing exact structural identity/replay test also creates
            # structural_versions using the service role in this same fixture.
            fixture.setUp()  # Independent device/producer for seq1.
            fixture.test_structural_revision_changes_once_across_concurrent_receipts()
        finally:
            PermissiveSchema.doClassCleanups()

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
        self.assertEqual(retained,[i if i.get('message')=='keep' else None for i in original])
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
