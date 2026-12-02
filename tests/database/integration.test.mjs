import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
let db;
const owner='00000000-0000-4000-8000-000000000001';
const other='00000000-0000-4000-8000-000000000002';
const boot='10000000-0000-4000-8000-000000000001';
const token='a'.repeat(64);
let device;
const q=async(sql,params=[]) => (await db.query(sql,params)).rows;
const rpc=async(name,args) => ['history','history_tail','history_frozen'].includes(name) ? q(`select * from public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args) : (await q(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,args))[0].result;
const batch=(seq, extras={})=>({schema_version:1,device_id:device,boot_id:boot,batch_id:crypto.randomUUID(),sent_at:null,clock_synced:false,samples:[{seq,uptime_s:seq*10,observed_at:null,cpu_pct:50,load1:null,mem_total_kb:100000,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:10,interfaces:[{name:'wan',role:'wan',rx_bytes:'100',tx_bytes:'200',rx_delta:100,tx_delta:200,elapsed_s:10,reset:false},{name:'usb0',role:'usbwan',rx_bytes:'30',tx_bytes:'40',rx_delta:30,tx_delta:40,elapsed_s:10,reset:false}]}],logs:[],...extras});
const platformSql=`create role anon; create role authenticated; create role service_role bypassrls;
 create schema auth; create table auth.users(id uuid primary key);
 create schema storage;
 create table storage.buckets(id text primary key,name text,public bool,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,metadata jsonb);
 alter table storage.objects enable row level security;
 grant usage on schema storage to authenticated; grant select on storage.objects to authenticated;
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 grant usage on schema auth to authenticated,service_role; grant execute on function auth.uid() to authenticated;
 insert into auth.users values ('${owner}'),('${other}');`;
before(async()=>{
 db=new PGlite();
 await db.exec(platformSql);
 const migrations=new URL('../../supabase/migrations/',import.meta.url);
 for(const file of readdirSync(migrations).filter(name=>name.endsWith('.sql')&&!name.endsWith('_cron.sql')).sort()){
  // Reproduce the actual hosted default-grant drift before remediation.
  if(file.endsWith('_restrict_bandwidth_bucket_grants.sql')){
    await db.exec('grant all on public.bandwidth_buckets to anon, authenticated');
    assert.equal((await q("select has_table_privilege('anon','public.bandwidth_buckets','TRUNCATE') allowed"))[0].allowed,true);
  }
  await db.exec(readFileSync(new URL(file,migrations),'utf8'));
 }
 await db.exec(`insert into public.enrollment_tokens(owner_id,token_hash,expires_at,name) values ('${owner}','${'e'.repeat(64)}',now()+interval '5 minutes','test');`);
 device=(await rpc('enroll_device',['e'.repeat(64),token,'test','fixture'])).device_id;
});
beforeEach(async()=>{await db.exec('reset role');await q('update private.device_credentials set window_start=now(),window_count=0')});
after(async()=>{await db?.close()});
test('billing grants are least privilege even with hosted automatic grants',async()=>{
 const [permissions]=await q(`select
   has_table_privilege('anon','public.bandwidth_buckets','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') anon_access,
   has_table_privilege('authenticated','public.bandwidth_buckets','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') owner_write,
   has_table_privilege('authenticated','public.bandwidth_buckets','SELECT') owner_read,
   has_table_privilege('service_role','public.bandwidth_buckets','INSERT') server_insert,
   has_table_privilege('service_role','public.bandwidth_buckets','UPDATE') server_update,
   has_table_privilege('service_role','public.bandwidth_buckets','DELETE') server_delete`);
 assert.deepEqual(permissions,{anon_access:false,owner_write:false,owner_read:true,server_insert:true,server_update:true,server_delete:true});
 await db.exec('set role anon');
 try{await assert.rejects(q('select 1 from public.bandwidth_buckets limit 1'),/permission denied/i);}
 finally{await db.exec('reset role');}
 await db.exec('set role authenticated');
 try{await assert.rejects(q('truncate public.bandwidth_buckets'),/permission denied/i);}
 finally{await db.exec('reset role');}
});
test('latest detail merge never retains a replaced CPU object timestamp',async()=>{
 const previous={cpu:{cores:{cpu0:50}},cpu_uptime_s:30,memory:{foo:7},detail_uptime_s:20};
 const updated={cpu:{cores:{cpu0:5}},detail_uptime_s:40};
 const merge=async(a,b)=>(await q('select private.merge_detail($1::jsonb,$2::jsonb) as detail',[JSON.stringify(a),JSON.stringify(b)]))[0].detail;
 assert.deepEqual(await merge(previous,updated),updated);
 assert.deepEqual(await merge(previous,{wifi:{bar:9}}),{...previous,wifi:{bar:9}});
 assert.deepEqual(await merge(previous,{cpu_uptime_s:40,wifi:{bar:9}}),{...previous,wifi:{bar:9}});
 assert.deepEqual(await merge({}, {cpu_uptime_s:40}),{});
 assert.deepEqual(await merge(previous,{cpu:null}),{cpu:null,memory:{foo:7},detail_uptime_s:20});
 assert.deepEqual(await merge(previous,{cpu:null,cpu_uptime_s:null}),{...previous,cpu:null,cpu_uptime_s:null});
});
test('bounded latest cache evicts whole older groups rather than all prior detail',async()=>{
 const merge=async(a,b)=>(await q('select private.merge_detail($1::jsonb,$2::jsonb) as detail',[JSON.stringify(a),JSON.stringify(b)]))[0].detail;
 const huge='x'.repeat(14000);
 let old={};
 for(const [key,stamp] of [['wifi',10],['service_resources',20],['routing_status',30],['monitor_health',40]]) {
  old=await merge(old,{[key]:{huge},[key+'_uptime_s']:stamp});
 }
 const updated=await merge(old,{qdiscs:[{huge}],qdisc_uptime_s:50});
 assert.equal(updated.cache_limited,true);
 assert.equal(updated.wifi,undefined);
 assert.equal(updated.wifi_uptime_s,undefined);
 assert.equal(updated.monitor_health_uptime_s,40);
 assert.equal(updated.qdisc_uptime_s,50);
 assert.ok(Buffer.byteLength(JSON.stringify(updated))<65536);
 assert.equal((await merge(updated,{cpu:{cores:{}},cpu_uptime_s:60})).cache_limited,true);
 const process=await merge({processes:[{}],process_group_omitted_count:4,process_group_omitted_rss_kb:200,processes_uptime_s:12},{processes:[],processes_uptime_s:30});
 assert.deepEqual(process,{processes:[],processes_uptime_s:30});
});
test('archive replacement queues old objects without reverting the new pointer',async()=>{
 const d=(await q('insert into public.devices(owner_id,name) values($1,$2) returning id',[owner,'ARCHIVE TEST FIXTURE']))[0].id;
 const oldPath=d+'/'+crypto.randomUUID()+'.json.gz',newPath=d+'/'+crypto.randomUUID()+'.json.gz';
 const id=(await q('insert into public.diagnostics(device_id,boot_id,payload,object_path) values($1,$2,$3,$4) returning id',[d,boot,{},oldPath]))[0].id;
 await q('update public.diagnostics set object_path=$1 where id=$2',[newPath,id]);
 assert.equal((await q('select object_path from public.diagnostics where id=$1',[id]))[0].object_path,newPath);
 assert.equal((await q('select count(*)::int n from private.storage_deletions where object_path=$1',[oldPath]))[0].n,1);
 await q('delete from public.devices where id=$1',[d]);
 const tasks=await rpc('claim_storage_deletions',[10]);
 assert.equal(tasks.length,2);
 for(const task of tasks)await rpc('finish_storage_deletion',[task.id,true,null]);
});
test('enrollment is single use, auth is distinct, token rotates atomically',async()=>{
 await assert.rejects(rpc('enroll_device',['e'.repeat(64),'b'.repeat(64),'x',null]),/enrollment/i);
 await assert.rejects(rpc('device_config',['c'.repeat(64)]),/credential/i);
 assert.equal((await rpc('device_config',[token])).device_id,device);
 await assert.rejects(rpc('rotate_device_token',[device,other,'b'.repeat(64)]),/owned/i);
});
test('ingest dedupes, rejects changed replay, protects latest and preserves null rollups/uplink totals',async()=>{
 const b=batch(2);
 assert.equal((await rpc('ingest_batch',[token,b])).accepted,true);
 assert.equal((await rpc('ingest_batch',[token,b])).duplicate,true);
 await assert.rejects(rpc('ingest_batch',[token,{...b,sent_at:new Date().toISOString()}]),/replay/i);
 await rpc('ingest_batch',[token,batch(1)]);
 const latest=(await q('select * from public.device_latest'))[0]; assert.equal(latest.seq,2);
 assert.equal((await q('select count(*)::int n from public.metric_samples'))[0].n,2);
 const roll=(await q('select sum(sample_count)::int sample_count,sum(cpu_sum)::float8 cpu_sum,sum(mem_available_sum) mem_available_sum,sum(mem_available_count)::int mem_available_count from public.metric_rollups where resolution_s=60'))[0];
 assert.equal(roll.sample_count,2); assert.equal(roll.cpu_sum,100); assert.equal(roll.mem_available_sum,null); assert.equal(roll.mem_available_count,0);
 const daily=await q('select role,sum(rx_bytes)::int bytes from public.bandwidth_buckets group by role order by role');
 assert.deepEqual(daily,[{role:'usbwan',bytes:60},{role:'wan',bytes:200}]);
});
test('rollup counters use bounded integers while the history API preserves bigint counts',async()=>{
 const counts=['sample_count','cpu_count','mem_available_count','temp_count','rx_delta_count','tx_delta_count'];
 const cols=await q("select column_name,data_type from information_schema.columns where table_schema='public' and table_name='metric_rollups' and column_name=any($1::text[])",[counts]);
 assert.equal(cols.length,6);assert.ok(cols.every(c=>c.data_type==='integer'));
 await assert.rejects(q("update public.metric_rollups set cpu_count=sample_count+1 where device_id=$1",[device]),/metric_rollups_count_bounds/);
 await assert.rejects(q("update public.metric_rollups set sample_count=-1 where device_id=$1",[device]),/metric_rollups_count_bounds/);
 assert.equal((await q("select pg_get_function_result('public.history(uuid,timestamptz,timestamptz)'::regprocedure) result"))[0].result.includes('sample_count bigint'),true);
});

test('versioned raw layout is lossless across packed ingestion, replay, latest, billing and historical reads',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'PACKED RAW FIXTURE') returning id",[owner]))[0].id;
 const secret='9'.repeat(64),session=crypto.randomUUID(),t=new Date(Date.now()-60000);
 await q('insert into private.device_credentials(device_id,token_hash) values($1,$2)',[id,secret]);
 const modes={user:10,nice:0,system:5,idle:85,iowait:0,irq:0,softirq:0,steal:0,guest:0,guest_nice:0};
 const iface={name:'wan',role:'wan',rx_bytes:'18446744073709551615',tx_bytes:'000001',rx_delta:0,tx_delta:5,elapsed_s:10,reset:false};
 const sample={...batch(2).samples[0],observed_at:t.toISOString(),interfaces:[iface],detail:{cpu:{modes,window_s:10},cpu_uptime_s:20}};
 const canonical={...batch(2),device_id:id,boot_id:session,clock_synced:true,samples:[sample]};
 const encoded={...canonical,samples:[{...sample,interfaces:[['i1',...Object.values(iface)]],detail:{...sample.detail,cpu:{...sample.detail.cpu,modes:['m1',...Object.values(modes)]}}}]};
 try{
  await db.exec('set role service_role');
  const receipt=await rpc('ingest_packed_batch',[secret,encoded]);
  assert.equal(receipt.accepted,true);assert.equal(receipt.diagnostics_reason,'no_diagnostics');
  const replay=await rpc('ingest_batch',[secret,canonical]);
  assert.equal(replay.duplicate,true);assert.equal(replay.diagnostics_reason,'no_diagnostics');
  await assert.rejects(rpc('ingest_packed_batch',[secret,{...encoded,sent_at:t.toISOString()}]),/replay/i);
  await db.exec('reset role');
  const raw=(await q('select detail,interfaces from public.metric_samples where device_id=$1',[id]))[0];
  assert.deepEqual(raw.detail.cpu.modes,encoded.samples[0].detail.cpu.modes);
  assert.deepEqual(raw.interfaces,encoded.samples[0].interfaces);
  const latest=(await q('select detail,interfaces from public.device_latest where device_id=$1',[id]))[0];
  assert.deepEqual(latest.detail,sample.detail);assert.deepEqual(latest.interfaces,[iface]);
  const billed=(await q('select sum(rx_bytes)::int rx,sum(tx_bytes)::int tx from public.bandwidth_buckets where device_id=$1',[id]))[0];
  assert.deepEqual(billed,{rx:0,tx:5});
  assert.equal((await q('select diagnostics_reason from private.ingest_batches where device_id=$1',[id]))[0].diagnostics_reason,null);
  const extended={...iface,custom:null};
  const preserve=(await q('select private.pack_raw_interfaces($1::jsonb) p',[JSON.stringify([extended])]))[0].p;
  assert.deepEqual(preserve,[extended]);
  const partial={detail:{cpu:{modes:{user:0,extra:1}}}};
  assert.deepEqual((await q('select private.pack_raw_detail($1::jsonb) p',[JSON.stringify(partial)]))[0].p,partial.detail);
  for(const invalid of [null,[],{},[null],['unknown']]){
   const result=(await q('select public.unpack_sample_interfaces($1::jsonb) p',[JSON.stringify(invalid)]))[0].p;
   assert.deepEqual(result,invalid);
  }
  await db.exec("set role authenticated;set request.jwt.claim.sub='"+owner+"'");
  const historical=await rpc('historical_snapshot',[id,new Date(+t-1000),new Date(+t+1000)]);
  assert.deepEqual(historical.detail,sample.detail);assert.deepEqual(historical.interfaces,[iface]);
  const history=await rpc('history',[id,new Date(+t-1000),new Date(+t+1000)]);
  assert.equal(history[0].cpu_window_s,10);
  await assert.rejects(rpc('ingest_packed_batch',[secret,encoded]),/permission denied/i);
  await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+other+"'");
  await assert.rejects(rpc('historical_snapshot',[id,new Date(+t-1000),new Date(+t+1000)]),/device not owned/);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('RLS isolates two owners and denies direct credential access and privileged RPCs',async()=>{
 await db.exec(`set role authenticated; set request.jwt.claim.sub='${other}';`);
 assert.equal((await q('select * from public.devices')).length,0);
 await assert.rejects(q('select * from private.device_credentials'),/permission denied/);
 await assert.rejects(rpc('device_config',[token]),/permission denied/);
 await assert.rejects(rpc('history',[device,new Date(Date.now()-60000),new Date()]),/owned/i);
 await db.exec(`set request.jwt.claim.sub='${owner}';`);
 assert.equal((await q('select * from public.devices')).length,1);
 assert.ok((await rpc('history',[device,new Date(Date.now()-60000),new Date(Date.now()+60000)])).length>0);
 await db.exec('reset role');
});
test('service operations and notification retry/claim work; maintenance keeps additive rollups',async()=>{
 await rpc('maintenance',[]);
 assert.equal((await q('select sum(sample_count)::int n from public.metric_rollups where resolution_s=60'))[0].n,2);
 const usage=await rpc('resource_usage',[]); assert.ok(usage.database_bytes>0);
 await db.exec(`update public.devices set last_seen_at=now()-interval '10 minutes',notification_enabled_at=now()-interval '1 second' where id='${device}'`);
 await rpc('maintenance',[]);
 assert.equal((await q("select count(*)::int n from public.alerts where rule_key='offline' and resolved_at is null"))[0].n,1);
 const notifications=await rpc('claim_notification_attempts',[20,owner]); assert.ok(notifications.length>=1);
 await rpc('finish_notification',[notifications[0].id,notifications[0].attempts,false,'fixture failure']);
 assert.equal((await q('select attempts from private.notification_queue where id=$1',[notifications[0].id]))[0].attempts,1);
});
test('thresholds sustain on sample time, reset between breaches, and recover with hysteresis',async()=>{
 const rule=(await q("insert into public.alert_rules(device_id,metric,operator,threshold,sustain_s,hysteresis,cooldown_s) values($1,'cpu_pct','gt',80,20,10,0) returning id",[device]))[0].id;
 const t=Date.now()-60000;
 const make=(seq,cpu,offset)=>({...batch(seq).samples[0],cpu_pct:cpu,observed_at:new Date(t+offset*1000).toISOString()});
 await rpc('ingest_batch',[token,batch(10,{clock_synced:true,samples:[make(10,90,0),make(11,90,10),make(12,50,20),make(13,90,30)]})]);
 assert.equal((await q('select count(*)::int n from public.alerts where rule_key=$1 and resolved_at is null',[rule]))[0].n,0);
 await rpc('ingest_batch',[token,batch(15,{clock_synced:true,samples:[make(14,90,40),make(15,90,50)]})]);
 assert.equal((await q('select count(*)::int n from public.alerts where rule_key=$1 and resolved_at is null',[rule]))[0].n,1);
 await rpc('ingest_batch',[token,batch(16,{clock_synced:true,samples:[make(16,75,55)]})]);
 assert.equal((await q('select count(*)::int n from public.alerts where rule_key=$1 and resolved_at is null',[rule]))[0].n,1);
 await rpc('ingest_batch',[token,batch(17,{clock_synced:true,samples:[make(17,70,60)]})]);
 assert.equal((await q('select count(*)::int n from public.alerts where rule_key=$1 and resolved_at is null',[rule]))[0].n,0);
});
test('storage deletion outbox survives device cascade and supports leased retry',async()=>{
 const path=device+'/'+crypto.randomUUID()+'.json.gz';
 const id=(await q('insert into public.diagnostics(device_id,boot_id,payload,object_path) values($1,$2,$3,$4) returning id',[device,boot,{},path]))[0].id;
 await q('delete from public.diagnostics where id=$1',[id]);
 await assert.rejects(rpc('enqueue_storage_deletion',['../../foreign.json.gz']),/invalid archive/);
 await rpc('enqueue_storage_deletion',[path]);
 const tasks=await rpc('claim_storage_deletions',[10]); assert.equal(tasks[0].object_path,path);assert.equal(tasks.length,1);
 assert.equal((await rpc('claim_storage_deletions',[10])).length,0);
 await rpc('finish_storage_deletion',[tasks[0].id,true,null]);
 assert.equal((await q('select * from private.storage_deletions')).length,0);
});
test('archive cleanup never leases a path still referenced by diagnostic metadata',async()=>{
 const path=device+'/'+crypto.randomUUID()+'.json.gz',queuedPath=device+'/'+crypto.randomUUID()+'.json.gz';
 const snapshot=(await q('insert into public.diagnostics(device_id,boot_id,payload,object_path) values($1,$2,$3,$4) returning id',[device,boot,{},path]))[0].id;
 await rpc('enqueue_storage_deletion',[path]);
 assert.equal((await q('select count(*)::int n from private.storage_deletions where object_path=$1',[path]))[0].n,0);
 // Simulate a queue item written by a previous Worker while the reference still exists.
 await q('insert into private.storage_deletions(object_path) values($1)',[path]);
 assert.deepEqual(await rpc('claim_storage_deletions',[10]),[]);
 await rpc('enqueue_storage_deletion',[queuedPath]);
 await assert.rejects(q('update public.diagnostics set object_path=$1 where id=$2',[queuedPath,snapshot]),/queued for deletion/);
 await q('delete from public.diagnostics where id=$1',[snapshot]);
 const tasks=await rpc('claim_storage_deletions',[10]);
 assert.deepEqual(tasks.map(x=>x.object_path).sort(),[path,queuedPath].sort());
 for(const task of tasks)await rpc('finish_storage_deletion',[task.id,true,null]);
});
test('an expired notification attempt cannot finish a newer claim',async()=>{
 await db.exec('update private.notification_queue set available_at=now()-interval \'1 second\',claimed_until=null,last_error=null where delivered_at is null');
 const [first]=await rpc('claim_notification_attempts',[1,owner]);
 assert.ok(first);
 await q("update private.notification_queue set claimed_until=now()-interval '1 second' where id=$1",[first.id]);
 const [second]=await rpc('claim_notification_attempts',[1,owner]);
 assert.equal(second.id,first.id);
 assert.equal(second.attempts,first.attempts+1);
 await rpc('finish_notification',[first.id,first.attempts,false,'stale failure']);
 const [current]=await q('select claimed_until,last_error,delivered_at from private.notification_queue where id=$1',[second.id]);
 assert.ok(current.claimed_until);
 assert.equal(current.last_error,null);
 assert.equal(current.delivered_at,null);
 await rpc('finish_notification',[second.id,second.attempts,true,null]);
 assert.ok((await q('select delivered_at from private.notification_queue where id=$1',[second.id]))[0].delivered_at);
});
test('history uses minute rollups for incomplete raw buckets inside the configured retention',async()=>{
 const id=(await q("insert into public.devices(owner_id,name,config) values($1,$2,'{\"retention_raw_days\":7}') returning id",[owner,'RETAINED COVERAGE FIXTURE']))[0].id;
 const started=Math.floor((Date.now()-5*86400000)/60000)*60000;
 const time=(offset)=>new Date(started+offset*1000);
 try{
  for(const [seq,offset,cpu] of [[1,12,20],[2,22,50],[3,72,90]]){
   await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct,rx_bytes_delta,tx_bytes_delta,elapsed_s) values($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,boot,seq,time(offset),offset,cpu,seq===1 ? 100000 : null,seq===1 ? 0 : null,seq===1 ? 20 : null]);
   await q('select private.accumulate_sample(s) from public.metric_samples s where device_id=$1 and seq=$2',[id,seq]);
  }
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${owner}'`);
  const raw=await rpc('history',[id,time(10),time(90)]);
  assert.deepEqual(raw.map(x=>Number(x.sample_count)),[1,1,1]);
  assert.deepEqual(raw.map(x=>Number(x.rx_delta_count)),[1,0,0]);
  assert.equal(raw[0].traffic_window_exact, false);
  const containedRaw = await rpc('history',[id,time(-10),time(90)]);
  assert.equal(containedRaw[0].traffic_window_exact, true);
  await db.exec('reset role');
  await q('delete from public.metric_samples where device_id=$1 and seq=1',[id]);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${owner}'`);
  const minute=await rpc('history',[id,time(10),time(90)]);
  assert.deepEqual(minute.map(x=>[Number(x.sample_count),x.cpu_pct]),[[2,35],[1,90]]);
  assert.deepEqual(minute.map(x=>[Number(x.rx_delta_count),Number(x.tx_delta_count)]),[[1,1],[0,0]]);
  assert.equal(Number(minute[0].rx_bytes_delta),100000);
  assert.deepEqual(minute.map(x=>x.traffic_window_exact),[false,false]);
  const aligned=await rpc('history',[id,time(0),time(120)]);
  assert.deepEqual(aligned.map(x=>x.traffic_window_exact),[false,false]);
  const laterRaw=await rpc('history',[id,time(60),time(90)]);
  assert.deepEqual(laterRaw.map(x=>new Date(x.bucket).valueOf()),[time(72).valueOf()]);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});
test('history rejects non-owners and invalid ranges', async () => {
 await db.exec(`set role authenticated; set request.jwt.claim.sub='${other}'`);
 const from = new Date('2026-11-25T00:00:00Z');
 const to = new Date('2026-11-26T00:00:00Z');
 await assert.rejects(rpc('history',[device,from,to]), { code: '42501' });
 await db.exec(`set request.jwt.claim.sub='${owner}'`);
 await assert.rejects(rpc('history',[device,null,to]), { code: '22023' });
 await assert.rejects(rpc('history',[device,to,from]), { code: '22023' });
 await assert.rejects(rpc('history',[device,from,new Date('2028-01-01T00:00:00Z')]), { code: '22023' });
});
test('history returns a minute bucket if complete raw data exceeds the response limit',async()=>{
 const id=(await q('insert into public.devices(owner_id,name) values($1,$2) returning id',[owner,'DENSE HISTORY FIXTURE']))[0].id;
 const minute=new Date(Math.floor((Date.now()-3600000)/60000)*60000);
 const end=new Date(minute.valueOf()+60000);
 try{
  await q(`insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct)
   select $1,$2,i,$3::timestamptz+i*interval '1 millisecond',i,50 from generate_series(1,2161) i`,[id,boot,minute]);
  await q(`insert into public.metric_rollups(device_id,resolution_s,bucket,sample_count,cpu_sum,cpu_count,mem_available_count,temp_count)
   values($1,60,$2,2161,50*2161,2161,0,0)`,[id,minute]);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${owner}'`);
  const rows=await rpc('history',[id,minute,end]);
  assert.equal(rows.length,1);
  assert.equal(Number(rows[0].sample_count),2161);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});
test('maintenance deletes expired raw rows but replay cannot re-add their rollups',async()=>{
 const total=(await q('select sum(sample_count)::int n from public.metric_rollups where resolution_s=60'))[0].n;
 await db.exec("update public.metric_samples set received_at=now()-interval '10 days'");
 await rpc('maintenance',[]);
 assert.equal((await q('select count(*)::int n from public.metric_samples'))[0].n,0);
 await rpc('ingest_batch',[token,batch(1)]);
 assert.equal((await q('select count(*)::int n from public.metric_samples'))[0].n,0);
 assert.equal((await q('select sum(sample_count)::int n from public.metric_rollups where resolution_s=60'))[0].n,total);
});
test('raw cap trims only surplus rows in bounded passes and retains replay watermarks',async()=>{
 const id=crypto.randomUUID(),small=crypto.randomUUID(),session=crypto.randomUUID(),credential='6'.repeat(64);
 await q('insert into public.devices(id,owner_id,name) values($1,$3,$4),($2,$3,$5)',[id,small,owner,'RAW CAP','UNDER CAP']);
 await q('insert into private.device_credentials(device_id,token_hash) values($1,$2)',[id,credential]);
 await q('insert into public.boot_sessions(device_id,boot_id) values($1,$2),($3,$2)',[id,session,small]);
 const state=async(deviceId)=>(await q('select count(*)::int n,min(seq)::int first,max(seq)::int last from public.metric_samples where device_id=$1',[deviceId]))[0];
 try{
  await q(`insert into public.metric_samples(device_id,boot_id,seq,effective_at,received_at,uptime_s)
    select $1,$2,n,now()-interval '1 day'+n*interval '1 second',now()-interval '1 day'+n*interval '1 second',n
    from generate_series(1,35001) n`,[id,session]);
  await q(`insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s)
    select $1,$2,n,now(),n from generate_series(1,10) n`,[small,session]);
  await rpc('maintenance',[]);
  assert.deepEqual(await state(id),{n:30001,first:1,last:35001});
  assert.equal(Number((await q('select discarded_through_seq from public.boot_sessions where device_id=$1',[id]))[0].discarded_through_seq),5001);
  assert.deepEqual(await state(small),{n:10,first:1,last:10});
  await rpc('maintenance',[]);
  assert.deepEqual(await state(id),{n:30000,first:5002,last:35001});
  assert.equal(Number((await q('select discarded_through_seq from public.boot_sessions where device_id=$1',[id]))[0].discarded_through_seq),5001);
  const replay=batch(100,{device_id:id,boot_id:session});
  assert.equal((await rpc('ingest_batch',[credential,replay])).accepted,true);
  assert.deepEqual(await state(id),{n:30000,first:5002,last:35001});
  assert.deepEqual(await state(small),{n:10,first:1,last:10});
  assert.equal(Number((await q('select discarded_through_seq from public.boot_sessions where device_id=$1',[small]))[0].discarded_through_seq),-1);
 }finally{
  await q('delete from public.devices where id=$1 or id=$2',[id,small]);
 }
});

test('private Storage policy isolates owners and reports real object metadata bytes',async()=>{
 assert.equal((await q("select public from storage.buckets where id='router-diagnostics'"))[0].public,false);
 await q("insert into storage.objects(bucket_id,name,metadata) values('router-diagnostics',$1,'{\"size\":1234}')",[device+'/snapshot.json.gz']);
 assert.equal((await rpc('resource_usage',[])).archive_bytes,1234);
 await db.exec(`set role authenticated; set request.jwt.claim.sub='${other}'`);
 assert.equal((await q('select * from storage.objects')).length,0);
 await db.exec(`set request.jwt.claim.sub='${owner}'`);
 assert.equal((await q('select * from storage.objects')).length,1);
 await assert.rejects(q("insert into storage.objects(bucket_id,name) values('router-diagnostics','unauthorized')"),/permission denied/);
 await db.exec('reset role');
});
test('rollups use per-gauge counts and fall back to retained history after raw expiry',async()=>{
 const b=batch(18); b.samples[0].cpu_pct=null; b.samples[0].mem_available_kb=0;
 await rpc('ingest_batch',[token,b]);
 const totals=(await q('select sum(cpu_count)::int cpu_n,sum(sample_count)::int n,sum(mem_available_sum)::int mem_sum,sum(mem_available_count)::int mem_n from public.metric_rollups where resolution_s=60'))[0];
 assert.equal(totals.n-totals.cpu_n,1); assert.equal(totals.mem_n,1); assert.equal(totals.mem_sum,0);
 await db.exec(`set role authenticated;set request.jwt.claim.sub='${owner}'`);
 const rows=await rpc('history',[device,new Date(Date.now()-31*86400000),new Date(Date.now()+86400000)]);
 assert.ok(rows.length>0); assert.equal(Number(rows[0].mem_available_kb),0);
 await db.exec('reset role');
});
test('history exposes valid counts and true extrema for raw, rollup and incremental reads',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'HISTORY STATS') returning id",[owner]))[0].id;
 const t=Math.floor(Date.now()/60000)*60000-180000;
 const time=seconds=>new Date(t+seconds*1000);
 try{
  for(const [seq,offset,cpu,mem,temp] of [[1,10,0,100,20],[2,20,20,300,null],[3,30,null,200,40],[4,70,100,null,50]]){
   await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct,mem_available_kb,temp_c) values($1,$2,$3,$4,$5,$6,$7,$8)',[id,boot,seq,time(offset),offset,cpu,mem,temp]);
   await q('select private.accumulate_sample(s) from public.metric_samples s where device_id=$1 and seq=$2',[id,seq]);
  }
  await db.exec("set role authenticated;set request.jwt.claim.sub='"+owner+"'");
  const raw=await rpc('history',[id,time(0),time(120)]);
  assert.equal(raw.length,4);
  assert.deepEqual(raw.map(r=>[Number(r.cpu_count),Number(r.mem_available_count),Number(r.temp_count)]),[[1,1,1],[1,1,0],[0,1,1],[1,0,1]]);
  assert.equal(raw[1].temp_min,null);assert.equal(raw[2].cpu_min,null);
  assert.equal(Number(raw[1].mem_available_max),300);
  const full=await rpc('history',[id,time(-21600),time(120)]);
  assert.equal(full.length,2);
  const a=full[0],b=full[1];
  assert.deepEqual([a.sample_count,a.cpu_count,a.mem_available_count,a.temp_count].map(Number),[3,2,3,2]);
  assert.equal(a.cpu_min,0);
  const stats=[a.cpu_pct,a.cpu_max,a.mem_available_kb,a.mem_available_min,a.mem_available_max,a.temp_c,a.temp_min,a.temp_max];
  assert.ok(stats.every(v=>v!==null&&v!==undefined));assert.deepEqual(stats.map(Number),[10,20,200,100,300,30,20,40]);
  assert.equal(Number(b.mem_available_count),0);assert.equal(b.mem_available_min,null);
  const tail=await rpc('history_tail',[id,time(-21600),time(120),time(70)]);
  assert.deepEqual(tail,full.slice(1));
  await db.exec('reset role;set role anon');
  await assert.rejects(rpc('history',[id,time(0),time(120)]),/permission denied/);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('raw CPU durations require valid same-sample monotonic provenance',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'CPU WINDOW FIXTURE') returning id",[owner]))[0].id;
 const t=Math.floor(Date.now()/60000)*60000-180000;
 const time=seconds=>new Date(t+seconds*1000);
 try{
  const fixtures=[
   [0,{cpu:{window_s:10},cpu_uptime_s:99}],
   [90,{cpu:{window_s:30},cpu_uptime_s:100}],
   [30,{cpu:{window_s:'10'},cpu_uptime_s:100}],
   [30,{cpu:{window_s:10},cpu_uptime_s:101}],
   [30,{cpu:{window_s:10},cpu_uptime_s:5}],
   [30,{cpu:{window_s:0},cpu_uptime_s:99}],
   [30,{cpu:{window_s:3601},cpu_uptime_s:99}],
   [null,{cpu:{window_s:10},cpu_uptime_s:99}],
   [30,null],
   [30,{cpu:{window_s:10}}],
  ];
  for(const [i,[cpu,detail]] of fixtures.entries()){
   await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct,detail) values($1,$2,$3,$4,100,$5,$6)',[id,boot,i+1,time(i+1),cpu,detail===null?null:JSON.stringify(detail)]);
   await q('select private.accumulate_sample(s) from public.metric_samples s where device_id=$1 and seq=$2',[id,i+1]);
  }
  await db.exec("set role authenticated;set request.jwt.claim.sub='"+owner+"'");
  const raw=await rpc('history',[id,time(0),time(60)]);
  assert.deepEqual(raw.map(r=>r.cpu_window_s),[10,30,...Array(8).fill(null)]);
  assert.equal(raw[0].cpu_pct,0);
  const rollup=await rpc('history',[id,time(-21600),time(60)]);
  assert.equal(rollup.length,1);assert.equal(rollup[0].cpu_window_s,null);
  const tail=await rpc('history_tail',[id,time(-21600),time(60),time(0)]);
  assert.deepEqual(tail,rollup);
  await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+other+"'");
  await assert.rejects(rpc('history',[id,time(0),time(60)]),/device not owned/);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('CPU interval rollups accumulate complete durations and never reinterpret older buckets',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'CPU ROLLUP FIXTURE') returning id",[owner]))[0].id;
 const t=Math.floor(Date.now()/60000)*60000-180000;
 const time=seconds=>new Date(t+seconds*1000);
 try{
  const insert=async(seq,offset,cpu,seconds)=>{
   const detail=seconds===null?null:JSON.stringify({cpu:{window_s:seconds},cpu_uptime_s:100});
   await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct,detail) values($1,$2,$3,$4,100,$5,$6)',[id,boot,seq,time(offset),cpu,detail]);
   await q('select private.accumulate_sample(s) from public.metric_samples s where device_id=$1 and seq=$2',[id,seq]);
  };
  await insert(1,10,0,10);await insert(2,20,90,30);await insert(3,30,null,null);
  const buckets=()=>q('select resolution_s,cpu_count,cpu_duration_s,cpu_duration_sum from public.metric_rollups where device_id=$1 order by resolution_s',[id]);
  assert.equal((await buckets()).length,4);
  for(const r of await buckets())assert.deepEqual([Number(r.cpu_count),r.cpu_duration_s,r.cpu_duration_sum],[2,40,2700]);
  await db.exec("set role authenticated;set request.jwt.claim.sub='"+owner+"'");
  const rows=await rpc('history',[id,time(-21600),time(60)]);
  assert.equal(rows[0].cpu_interval_avg,67.5);assert.equal(rows[0].cpu_window_s,40);
  assert.deepEqual(await rpc('history_tail',[id,time(-21600),time(60),time(0)]),rows);
  await db.exec('reset role');
  // Untimed valid observations poison the duration statistic permanently.
  await insert(4,40,20,null);await insert(5,50,30,10);
  for(const r of await buckets()){assert.equal(r.cpu_duration_s,null);assert.equal(r.cpu_duration_sum,null);}
  // An old bucket with valid observations but no duration cannot be backfilled.
  await q('update public.metric_rollups set cpu_duration_s=null,cpu_duration_sum=null where device_id=$1',[id]);
  await insert(6,55,60,10);
  for(const r of await buckets())assert.equal(r.cpu_duration_s,null);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('CPU rollup interval mean preserves 100 percent and leaves invalid and untimed values visible',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'CPU ROUNDING FIXTURE') returning id",[owner]))[0].id;
 const t=Math.floor(Date.now()/60000)*60000-180000;
 const time=seconds=>new Date(t+seconds*1000);
 const read=async()=>{
  await db.exec("set role authenticated;set request.jwt.claim.sub='"+owner+"'");
  try{
   const full=await rpc('history',[id,time(-21600),time(60)]);
   const tail=await rpc('history_tail',[id,time(-21600),time(60),time(0)]);
   assert.deepEqual(tail,full);return full[0].cpu_interval_avg;
  }finally{await db.exec('reset role');}
 };
 try{
  for(const [seq,seconds] of [[1,10.1],[2,10.7]]){
   await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct,detail) values($1,$2,$3,$4,100,100,$5)',[id,boot,seq,time(seq*10),JSON.stringify({cpu:{window_s:seconds},cpu_uptime_s:100})]);
   await q('select private.accumulate_sample(s) from public.metric_samples s where device_id=$1 and seq=$2',[id,seq]);
  }
  assert.equal(await read(),100);
  // Explicitly reproduce the floating-point overshoot independent of the
  // engine's summation order, without concealing materially invalid values.
  await q('update public.metric_rollups set cpu_duration_sum=cpu_duration_s*100.00000000000001 where device_id=$1',[id]);
  assert.equal(await read(),100);
  await q('update public.metric_rollups set cpu_duration_sum=cpu_duration_s*100.01 where device_id=$1',[id]);
  assert.ok(await read()>100.001);
  await q('update public.metric_rollups set cpu_duration_sum=null,cpu_duration_s=null where device_id=$1',[id]);
  assert.equal(await read(),null);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('historical CPU snapshot binds timestamp to the same winning observation',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'CPU SNAPSHOT FIXTURE') returning id",[owner]))[0].id;
 const t=Date.now()-120000,time=s=>new Date(t+s*1000);
 const put=(seq,detail)=>q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,detail) values($1,$2,$3,$4,$5,$6)',[id,boot,seq,time(seq*10),seq*10,JSON.stringify(detail)]);
 const read=async()=>{
  await db.exec("set role authenticated;set request.jwt.claim.sub='"+owner+"'");
  try{return (await rpc('historical_snapshot',[id,time(0),time(100)])).detail;}
  finally{await db.exec('reset role');}
 };
 try{
  await put(1,{cpu:{cores:{cpu0:10}},cpu_uptime_s:10});
  await put(2,{cpu_uptime_s:20,wifi:{observed:true}});
  assert.deepEqual(await read(),{cpu:{cores:{cpu0:10}},cpu_uptime_s:10,wifi:{observed:true}});
  await put(3,{cpu:{cores:{cpu0:30}}});
  assert.deepEqual(await read(),{cpu:{cores:{cpu0:30}},wifi:{observed:true}});
  await put(4,{cpu:null,cpu_uptime_s:null});
  assert.deepEqual(await read(),{cpu:null,cpu_uptime_s:null,wifi:{observed:true}});
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('known old boot cannot replace latest; distinct boot inventory and log events are retained',async()=>{
 const boot2=crypto.randomUUID();
 await rpc('ingest_batch',[token,batch(1,{boot_id:boot2,inventory:{firmware:'fixture-only'},logs:[{seq:1,uptime_s:10,observed_at:null,severity:2,service:'kernel',message:'Out of memory: fixture',count:3},{seq:2,uptime_s:10,observed_at:null,severity:3,service:'ath11k',message:'firmware crashed',count:1}]})]);
 await rpc('ingest_batch',[token,batch(30)]);
 assert.equal((await q('select boot_id from public.device_latest'))[0].boot_id,boot2);
 assert.equal((await q('select count(*)::int n from public.boot_sessions where device_id=$1',[device]))[0].n,2);
 assert.equal((await q("select count(*)::int n from public.alerts where rule_key like 'oom:%' or rule_key like 'ath11k:%'"))[0].n,2);
 assert.equal((await q('select count from public.system_logs where seq=1 and boot_id=$1',[boot2]))[0].count,3);
});
test('advanced sparse thresholds and two explicit failed probes alert without treating missing capabilities as failure',async()=>{
 const current=(await q('select boot_id from public.device_latest'))[0].boot_id;
 const id=(await q("insert into public.alert_rules(device_id,metric,operator,threshold,sustain_s,hysteresis,cooldown_s) values($1,'conntrack_pct','gt',80,0,10,0) returning id",[device]))[0].id;
 for(const seq of [100,101]) {
  const b=batch(seq,{boot_id:current}); b.samples[0].detail={firewall:{conntrack_count:90,conntrack_max:100},connectivity:{ipv4:{available:true,reachable:false},dns:{available:true,reachable:false}}};
  await rpc('ingest_batch',[token,b]);
  if(seq===100) assert.equal((await q("select count(*)::int n from public.alerts where rule_key like 'reachability:%' and resolved_at is null"))[0].n,0);
 }
 assert.equal((await q('select count(*)::int n from public.alerts where rule_key=$1 and resolved_at is null',[id]))[0].n,1);
 assert.equal((await q("select count(*)::int n from public.alerts where rule_key like 'reachability:%' and resolved_at is null"))[0].n,2);
 const b=batch(102,{boot_id:current});b.samples[0].detail={firewall:{conntrack_count:60,conntrack_max:100},connectivity:{ipv4:{available:true,reachable:true},dns:{available:true,reachable:true}}};
 await rpc('ingest_batch',[token,b]);
 assert.equal((await q("select count(*)::int n from public.alerts where (rule_key like 'reachability:%' or rule_key=$1) and resolved_at is null",[id]))[0].n,0);
});
test('budget degrades low priority payloads before hard stop and reports dropped logs',async()=>{
 const baseline=(await q('select live_bytes from private.storage_budget'))[0].live_bytes;
 await db.exec('update private.storage_budget set live_bytes=335544321');
 const b=batch(31,{logs:[{seq:99,uptime_s:310,observed_at:null,severity:5,service:'fixture',message:'low priority',count:1}]}); b.samples[0].detail={large:'fixture'};
 assert.equal((await rpc('ingest_batch',[token,b])).storage_degraded,true);
 assert.equal((await q('select detail from public.metric_samples where boot_id=$1 and seq=31',[boot]))[0].detail,null);
 assert.equal((await q('select dropped_logs from public.devices where id=$1',[device]))[0].dropped_logs,1);
 assert.equal((await q('select storage_mode from public.devices where id=$1',[device]))[0].storage_mode,'degraded');
 await db.exec('update private.storage_budget set live_bytes=419430401');
 const count=(await q('select count(*)::int n from public.metric_samples'))[0].n;
 const rejected=await rpc('ingest_batch',[token,batch(32)]); assert.equal(rejected.accepted,false); assert.equal(rejected.reason,'storage_budget');
 assert.equal((await q('select count(*)::int n from public.metric_samples'))[0].n,count);
 assert.equal((await q('select storage_mode from public.devices where id=$1',[device]))[0].storage_mode,'blocked');
 await q('update private.storage_budget set live_bytes=$1',[baseline]);
 await rpc('ingest_batch',[token,batch(33)]);
 assert.equal((await q('select storage_mode from public.devices where id=$1',[device]))[0].storage_mode,'normal');
 await rpc('ingest_batch',[token,b]);
 assert.equal((await q('select storage_mode from public.devices where id=$1',[device]))[0].storage_mode,'normal');
});
test('catalog enforces RLS, explicit RPC grants, and fixed privileged search paths',async()=>{
 const exposed=await q("select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and not c.relrowsecurity"); assert.deepEqual(exposed,[]);
 const unsafe=await q("select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in('public','private') and p.prosecdef and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute') or not exists(select 1 from unnest(p.proconfig) c where c like 'search_path=%'))"); assert.deepEqual(unsafe,[]);
 await db.exec('set role anon'); await assert.rejects(q('select * from public.devices'),/permission denied/);await db.exec('reset role');
});
test('diagnostic receipt distinguishes stored, budget-skipped, and historical unknown replay',async()=>{
 const plain=batch(699);const plainReceipt=await rpc('ingest_batch',[token,plain]);assert.equal(plainReceipt.diagnostics_accepted,false);assert.equal(plainReceipt.diagnostics_reason,'no_diagnostics');assert.equal(plainReceipt.diagnostics_request_id,null);
 const plainReplay=await rpc('ingest_batch',[token,plain]);assert.equal(plainReplay.duplicate,true);assert.equal(plainReplay.diagnostics_accepted,false);assert.equal(plainReplay.diagnostics_reason,'no_diagnostics');
 await q("update public.devices set config=config||'{\"diagnostics_enabled\":true}' where id=$1",[device]);
 const diagnostic=(n)=>batch(n,{diagnostics:{request_id:crypto.randomUUID(),kind:'memory',snapshot:{fixture:true}}});
 const good=diagnostic(700);
 good.diagnostics.kind='ppe';
 good.diagnostics.snapshot={started_uptime_s:10,finished_uptime_s:12,sources:{qm:{status:'observed_sparse',total_rows:300,rows:[{scope:'queue',index:299,counters:{tx:'4294967295',pending:'0',drops:'1'}}]},bm:{status:'unavailable',rows:[]}}};
 let receipt=await rpc('ingest_batch',[token,good]);
 assert.equal(receipt.diagnostics_accepted,true);assert.equal(receipt.diagnostics_request_id,good.diagnostics.request_id);
 assert.equal((await q("select count(*)::int n from public.diagnostics where payload->>'request_id'=$1",[good.diagnostics.request_id]))[0].n,1);
 assert.deepEqual((await q("select payload from public.diagnostics where payload->>'request_id'=$1",[good.diagnostics.request_id]))[0].payload,good.diagnostics);
 const budget=(await q('select live_bytes from private.storage_budget'))[0].live_bytes;
 await db.exec('update private.storage_budget set live_bytes=335544321');
 const skipped=diagnostic(701);receipt=await rpc('ingest_batch',[token,skipped]);
 assert.equal(receipt.accepted,true);assert.equal(receipt.diagnostics_accepted,false);assert.equal(receipt.diagnostics_reason,'storage_budget');assert.equal(receipt.diagnostics_request_id,skipped.diagnostics.request_id);
 assert.equal((await q("select count(*)::int n from public.diagnostics where payload->>'request_id'=$1",[skipped.diagnostics.request_id]))[0].n,0);
 const successfulReplay=await rpc('ingest_batch',[token,good]);assert.equal(successfulReplay.duplicate,true);assert.equal(successfulReplay.diagnostics_accepted,true);
 await q('update private.storage_budget set live_bytes=$1',[budget]);
 receipt=await rpc('ingest_batch',[token,skipped]);assert.equal(receipt.duplicate,true);assert.equal(receipt.diagnostics_accepted,false);assert.equal(receipt.diagnostics_reason,'storage_budget');assert.equal(receipt.diagnostics_request_id,skipped.diagnostics.request_id);
 const historical=diagnostic(702);
 await q('insert into private.ingest_batches(device_id,batch_id,payload_hash) values($1,$2,md5($3::jsonb::text))',[device,historical.batch_id,historical]);
 receipt=await rpc('ingest_batch',[token,historical]);assert.equal(receipt.duplicate,true);assert.equal(receipt.diagnostics_accepted,null);assert.equal(receipt.diagnostics_reason,'historical_unknown');
 await assert.rejects(rpc('ingest_batch',[token,{...skipped,diagnostics:{...skipped.diagnostics,request_id:crypto.randomUUID()}}]),/replay/);
 await q("update public.devices set config=config||'{\"diagnostics_enabled\":false}' where id=$1",[device]);
 const disabled=diagnostic(703);receipt=await rpc('ingest_batch',[token,disabled]);assert.equal(receipt.accepted,true);assert.equal(receipt.diagnostics_accepted,false);assert.equal(receipt.diagnostics_reason,'cloud_diagnostics_disabled');
 assert.equal((await q("select count(*)::int n from public.diagnostics where payload->>'request_id'=$1",[disabled.diagnostics.request_id]))[0].n,0);
 await q("update public.devices set config=config||'{\"diagnostics_enabled\":true}' where id=$1",[device]);
 receipt=await rpc('ingest_batch',[token,disabled]);assert.equal(receipt.duplicate,true);assert.equal(receipt.diagnostics_accepted,false);assert.equal(receipt.diagnostics_reason,'cloud_diagnostics_disabled');
 await q("update public.devices set config=config||'{\"diagnostics_enabled\":false}' where id=$1",[device]);
});
test('billing-cycle quota uses Internet uplink totals and resolves when quota is disabled',async()=>{
 await q("update public.devices set config=config||'{\"monthly_quota_gb\":0.000000001}' where id=$1",[device]);
 await rpc('maintenance',[]);
 assert.equal((await q("select count(*)::int n from public.alerts where rule_key='monthly_quota' and resolved_at is null"))[0].n,1);
 await q("update public.devices set config=config||'{\"monthly_quota_gb\":0}' where id=$1",[device]);
 await rpc('maintenance',[]);
 assert.equal((await q("select count(*)::int n from public.alerts where rule_key='monthly_quota' and resolved_at is null"))[0].n,0);
});
test('owner rule edits work through RLS and rule removal resolves its active alert',async()=>{
 await db.exec(`set role authenticated;set request.jwt.claim.sub='${other}'`);
 await assert.rejects(q("insert into public.alert_rules(device_id,metric,operator,threshold) values($1,'cpu_pct','gt',80)",[device]),/row-level security/);
 await db.exec(`set request.jwt.claim.sub='${owner}'`);
 const rule=(await q("insert into public.alert_rules(device_id,metric,operator,threshold) values($1,'cpu_pct','gt',80) returning id",[device]))[0].id;
 await q('update public.alert_rules set threshold=90 where id=$1',[rule]);
 await db.exec('reset role');
 await q("insert into public.alerts(device_id,rule_key,severity,message) values($1,$2,'warning','fixture')",[device,rule]);
 await db.exec(`set role authenticated;set request.jwt.claim.sub='${owner}'`);
 await q('delete from public.alert_rules where id=$1',[rule]);
 const alert=(await q('select resolved_at from public.alerts where rule_key=$1',[rule]))[0];assert.ok(alert.resolved_at);
 await db.exec('reset role');
});
test('atomic device rate limit rejects excess requests without partial rows',async()=>{
 let limited=false;
 for(let i=3;i<20;i++) { try { await rpc('ingest_batch',[token,batch(i)]); } catch(e) { assert.match(e.message,/rate limit/); limited=true; break; } }
 assert.equal(limited,true);
});
test('actual host-fixture agent sample ingests without converting unavailable gauges to zero',{skip:!process.env.NICX_AGENT_SAMPLE},async()=>{
 const sample=JSON.parse(readFileSync(process.env.NICX_AGENT_SAMPLE,'utf8')); sample.seq=500;
 const current=(await q('select boot_id from public.device_latest'))[0].boot_id;
 const b=batch(500,{boot_id:current,samples:[sample]});
 const result=await rpc('ingest_batch',[token,b]);assert.equal(result.accepted,true);
 const stored=(await q('select * from public.metric_samples where device_id=$1 and boot_id=$2 and seq=500',[device,current]))[0];
 assert.equal(stored.cpu_pct,sample.cpu_pct);assert.equal(stored.temp_c,sample.temp_c);assert.equal(stored.mem_available_kb,sample.mem_available_kb);
 assert.deepEqual(stored.detail.capabilities,sample.detail.capabilities);
});
// Isolated devices keep these cadence regressions independent of earlier fixtures.
async function cadenceFixture(run,{metric='cpu_pct',threshold=80,sustain=240,config={}}={}) {
 const id=crypto.randomUUID(),credential=crypto.randomUUID().replaceAll('-','').repeat(2),session=crypto.randomUUID();
 await q('insert into public.devices(id,owner_id,name) values($1,$2,$3)',[id,owner,'CADENCE TEST FIXTURE']);
 await q('insert into private.device_credentials(device_id,token_hash) values($1,$2)',[id,credential]);
 await q('update public.devices set config=config||$1::jsonb where id=$2',[config,id]);
 const rule=(await q("insert into public.alert_rules(device_id,metric,operator,threshold,sustain_s,hysteresis,cooldown_s) values($1,$2,'gt',$3,$4,0,0) returning id",[id,metric,threshold,sustain]))[0].id;
 const started=Date.now()-86400000;
 let seq=0;
 const observe=async(offset,{cadence={sample_s:120,connectivity_s:30,detail_s:300},detail={},elapsed=120,cpu=95}={})=>{
  const sample={...batch(++seq).samples[0],uptime_s:offset+10,observed_at:new Date(started+offset*1000).toISOString(),cpu_pct:cpu,elapsed_s:elapsed,detail:{...detail,...(cadence===null?{}:{cadence})}};
  return rpc('ingest_batch',[credential,batch(seq,{device_id:id,boot_id:session,clock_synced:true,samples:[sample]})]);
 };
 const active=async(key)=>Number((await q('select count(*)::int n from public.alerts where device_id=$1 and rule_key=$2 and resolved_at is null',[id,key]))[0].n);
 try {await run({id,rule,observe,active});} finally {await q('delete from public.devices where id=$1',[id]);}
}
const failedIpv4={connectivity:{ipv4:{available:true,reachable:false}}};
test('cadence: local 120-second observations sustain CPU and consecutive probe alerts',async()=>{
 await cadenceFixture(async({rule,observe,active})=>{
  await observe(0,{detail:failedIpv4});await observe(120,{detail:failedIpv4});
  assert.equal(await active(rule),0);assert.equal(await active('reachability:ipv4'),1);
  await observe(240);
  assert.equal(await active(rule),1);
 });
});
test('cadence: adaptive 60-second probes preserve latency sustain and failure streaks',async()=>{
 await cadenceFixture(async({rule,observe,active})=>{
  const options={cadence:{sample_s:30,connectivity_s:60,detail_s:600},elapsed:30,detail:{connectivity:{ipv4:{available:true,reachable:false,latency_ms:100}}}};
  await observe(0,options);await observe(60,options);
  assert.equal(await active(rule),1);assert.equal(await active('reachability:ipv4'),1);
 },{metric:'latency_ms',threshold:50,sustain:60,config:{wifi_interval:15}});
});
test('cadence: hourly detail sustains PSI and conntrack rules despite faster cloud requests',async()=>{
 for(const metric of ['memory_psi_full_avg10','conntrack_pct'])await cadenceFixture(async({rule,observe,active})=>{
  const options={cadence:{sample_s:10,connectivity_s:30,detail_s:3600},elapsed:10,detail:{memory:{psi:{memory:{full:{avg10:95}}}},firewall:{conntrack_count:95,conntrack_max:100}}};
  await observe(0,options);await observe(3600,options);
  assert.equal(await active(rule),1,metric+' must use observed detail cadence');
 },{metric,sustain:3600,config:{detail_interval:60}});
});
test('cadence: legacy observations fall back to bounded monotonic elapsed time',async()=>{
 await cadenceFixture(async({rule,observe,active})=>{
  for(const offset of [0,120,240])await observe(offset,{cadence:null,elapsed:120,detail:failedIpv4});
  assert.equal(await active(rule),1);assert.equal(await active('reachability:ipv4'),1);
 });
});
test('cadence: a real gap still resets threshold sustain and probe failure streaks',async()=>{
 await cadenceFixture(async({rule,observe,active})=>{
  await observe(0,{detail:failedIpv4});await observe(1200,{detail:failedIpv4});
  assert.equal(await active(rule),0);assert.equal(await active('reachability:ipv4'),0);
  await observe(1320,{detail:failedIpv4});
  assert.equal(await active(rule),0);assert.equal(await active('reachability:ipv4'),1);
  await observe(1440);assert.equal(await active(rule),1);
 });
});
test('cadence: invalid metadata cannot extend continuity across a real gap',async()=>{
 for(const cadence of [{sample_s:'300',connectivity_s:'120',detail_s:'3600'},{sample_s:1e200,connectivity_s:1e200,detail_s:1e200},{sample_s:0,connectivity_s:-1,detail_s:null}])await cadenceFixture(async({rule,observe,active})=>{
  await observe(0,{cadence,elapsed:10,detail:failedIpv4});await observe(120,{cadence,elapsed:10,detail:failedIpv4});
  assert.equal(await active(rule),0);assert.equal(await active('reachability:ipv4'),0);
 },{sustain:120});
});
test('deleting a device with an active rule alert cascades without a resolution notification',async()=>{
 await cadenceFixture(async({id,rule,observe,active})=>{
  await observe(0);assert.equal(await active(rule),1);
  await q('delete from public.devices where id=$1',[id]);
  for(const table of ['devices','alert_rules','alerts','metric_samples']) {
   const key=table==='devices'?'id':'device_id';
   assert.equal((await q(`select count(*)::int n from public.${table} where ${key}=$1`,[id]))[0].n,0,table);
  }
  assert.equal((await q('select count(*)::int n from private.notification_queue where device_id=$1',[id]))[0].n,0);
  assert.equal((await q('select count(*)::int n from public.devices where id=$1',[device]))[0].n,1,'another device remains intact');
 },{sustain:0});
});
test('credential rotation revokes previous token, deletion queues archive paths even through cascades',async()=>{
 await rpc('rotate_device_token',[device,owner,'f'.repeat(64)]);
 await assert.rejects(rpc('device_config',[token]),/credential/);
 assert.equal((await rpc('device_config',['f'.repeat(64)])).device_id,device);
 await q('update public.devices set revoked_at=now() where id=$1',[device]);
 await assert.rejects(rpc('ingest_batch',['f'.repeat(64),batch(200)]),/credential/);
 const path=device+'/'+crypto.randomUUID()+'.json.gz';
 await q('insert into public.diagnostics(device_id,boot_id,payload,object_path) values($1,$2,$3,$4)',[device,boot,{},path]);
 await q('delete from public.devices where id=$1',[device]);
 const tasks=await rpc('claim_storage_deletions',[10]); assert.ok(tasks.some(t=>t.object_path===path));
 assert.equal((await q('select * from public.metric_samples')).length,0);
});

test('unchanged logical size leaves storage accounting row untouched',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'SIZE FIXTURE') returning id",[owner]))[0].id;
 try{
  const before=(await q('select ctid::text as location,live_bytes from private.storage_budget'))[0];
  await q('update public.devices set name=name where id=$1',[id]);
  assert.deepEqual((await q('select ctid::text as location,live_bytes from private.storage_budget'))[0],before);
  await q("update public.devices set name=name||'X' where id=$1",[id]);
  assert.equal(Number((await q('select live_bytes from private.storage_budget'))[0].live_bytes),Number(before.live_bytes)+1);
 }finally{await q('delete from public.devices where id=$1',[id]);}
});
test('bulk storage deletion accounts exact logical bytes once and remains transactional',async()=>{
 const id=crypto.randomUUID(),session=crypto.randomUUID();
 const budget=async()=>Number((await q('select live_bytes from private.storage_budget where singleton'))[0].live_bytes);
 const count=async()=>Number((await q('select count(*) n from budget_delete_writes'))[0].n);
 const size=async(table)=>Number((await q(`select coalesce(sum(octet_length(to_jsonb(r)::text)::bigint+256),0) n from ${table} r where device_id=$1`,[id]))[0].n);
 const tables=['public.metric_samples','public.system_logs','public.metric_rollups','public.bandwidth_buckets','private.ingest_batches'];
 const original=await budget();
 await q('insert into public.devices(id,owner_id,name) values($1,$2,$3)',[id,owner,'BULK DELETE FIXTURE']);
 const deviceBudget=await budget();
 await q(`insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,detail)
  select $1,$2,n,now(),n*10,jsonb_build_object('fixture',repeat('x',n%100)) from generate_series(1,300) n`,[id,session]);
 await q(`insert into public.system_logs(device_id,boot_id,seq,uptime_s,severity,service,message,count)
  select $1,$2,n,n*10,5,'fixture',repeat('x',n%50),1 from generate_series(1,50) n`,[id,session]);
 await q(`insert into public.metric_rollups(device_id,resolution_s,bucket,sample_count,cpu_count,mem_available_count,temp_count)
  select $1,60,now()+n*interval '1 minute',1,0,0,0 from generate_series(1,20) n`,[id]);
 await q(`insert into public.bandwidth_buckets(device_id,bucket,role,interface_name,rx_bytes)
  select $1,now()+n*interval '15 minutes','wan','fixture',n from generate_series(1,20) n`,[id]);
 await q(`insert into private.ingest_batches(device_id,batch_id,payload_hash)
  select $1,gen_random_uuid(),'fixture' from generate_series(1,20)`,[id]);
 const sizes=await Promise.all(tables.map(size));
 assert.equal(await budget(),deviceBudget+sizes.reduce((a,b)=>a+b,0));
 await db.exec(`create temporary table budget_delete_writes(dummy bool);
 create function pg_temp.track_budget_delete() returns trigger language plpgsql as $$begin
 insert into budget_delete_writes values(true);return null;end$$;
 create trigger test_budget_delete after update on private.storage_budget for each row execute function pg_temp.track_budget_delete();`);
 try{
  const before=await budget();
  await q('delete from public.metric_samples where device_id=$1 and seq<0',[id]);
  assert.equal(await count(),0);assert.equal(await budget(),before);
  await db.exec('begin');
  try{
   await q('delete from public.metric_samples where device_id=$1',[id]);
   assert.equal(await count(),1);assert.equal(await budget(),before-sizes[0]);
  }finally{await db.exec('rollback');}
  assert.equal(await count(),0);assert.equal(await budget(),before);
  for(let i=0;i<tables.length;i++){
   const start=await budget(),writes=await count();
   await q(`delete from ${tables[i]} where device_id=$1`,[id]);
   assert.equal(await budget(),start-sizes[i],tables[i]);
   assert.equal(await count(),writes+1,tables[i]);
  }
  assert.equal(await budget(),deviceBudget);
  // Cascading deletion must also account for the affected child rows.
  await q(`insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s)
   select $1,$2,n,now(),n*10 from generate_series(1,30) n`,[id,session]);
  await q('delete from public.devices where id=$1',[id]);
  assert.equal(await budget(),original);
 }finally{
  await db.exec('drop trigger test_budget_delete on private.storage_budget;drop function pg_temp.track_budget_delete();drop table budget_delete_writes;');
  await q('delete from public.devices where id=$1',[id]);
 }
});
test('batch aggregation writes each bucket once and preserves raw, sparse latest, and duplicate semantics',async()=>{
 const id=crypto.randomUUID(),credential='f'.repeat(64),session=crypto.randomUUID();
 await q('insert into public.devices(id,owner_id,name) values($1,$2,$3)',[id,owner,'BATCH WRITE FIXTURE']);
 await q('insert into private.device_credentials(device_id,token_hash) values($1,$2)',[id,credential]);
 await db.exec(`create temporary table batch_writes(relation_name text);
 create function pg_temp.track_batch_write() returns trigger language plpgsql as $$begin
 insert into batch_writes values(tg_table_name);return null;end$$;
 create trigger test_batch_writes after insert or update on public.metric_rollups for each row execute function pg_temp.track_batch_write();
 create trigger test_batch_writes after insert or update on public.device_latest for each row execute function pg_temp.track_batch_write();
 create trigger test_batch_writes after insert or update on public.bandwidth_buckets for each row execute function pg_temp.track_batch_write();`);
 try{
  const start=Math.floor((Date.now()-120000)/900000)*900000+60000;
  const samples=[1,2,3].map(seq=>({...batch(seq).samples[0],observed_at:new Date(start+seq*10000).toISOString(),cpu_pct:seq*10,
   rx_bytes_delta:seq===2?null:100,tx_bytes_delta:0,detail:{cpu:{cores:{cpu0:seq*10},window_s:seq===1?null:10},cpu_uptime_s:seq*10,...(seq===1?{memory:{foo:7}}:seq===3?{wifi:{bar:9}}:{})}}));
  const b=batch(3,{device_id:id,boot_id:session,clock_synced:true,samples});
  assert.equal((await rpc('ingest_batch',[credential,b])).accepted,true);
  assert.deepEqual(await q('select relation_name,count(*)::int as n from batch_writes group by 1 order by 1'),[
   {relation_name:'bandwidth_buckets',n:2},{relation_name:'device_latest',n:1},{relation_name:'metric_rollups',n:4}]);
  assert.equal((await q('select count(*)::int n from public.metric_samples where device_id=$1',[id]))[0].n,3);
  const latest=(await q('select seq,detail from public.device_latest where device_id=$1',[id]))[0];
  assert.equal(Number(latest.seq),3);assert.deepEqual(latest.detail,{memory:{foo:7},wifi:{bar:9},cpu:{cores:{cpu0:30},window_s:10},cpu_uptime_s:30});
  const roll=(await q('select sample_count,cpu_sum,cpu_min,cpu_max,rx_delta_count,tx_delta_count,rx_bytes,tx_bytes from public.metric_rollups where device_id=$1 and resolution_s=60',[id]))[0];
  assert.notEqual(roll.tx_bytes,null);
  assert.deepEqual([roll.sample_count,roll.cpu_sum,roll.cpu_min,roll.cpu_max,roll.rx_delta_count,roll.tx_delta_count,roll.rx_bytes,roll.tx_bytes].map(Number),[3,60,10,30,2,3,200,0]);
  assert.equal((await rpc('ingest_batch',[credential,b])).duplicate,true);
  assert.equal((await q('select count(*)::int n from batch_writes'))[0].n,7);
  const replayWithNewId={...b,batch_id:crypto.randomUUID()};
  assert.equal((await rpc('ingest_batch',[credential,replayWithNewId])).accepted,true);
  assert.equal((await q('select count(*)::int n from batch_writes'))[0].n,7);
 }finally{
  await db.exec('drop trigger test_batch_writes on public.metric_rollups;drop trigger test_batch_writes on public.device_latest;drop trigger test_batch_writes on public.bandwidth_buckets;drop function pg_temp.track_batch_write();drop table batch_writes;');
  await q('delete from public.devices where id=$1',[id]);
 }
});

test('duplicate memory gauges compact only on exact match and expand at the correct observation',async()=>{
 const id=crypto.randomUUID(),credential='7'.repeat(64),session=crypto.randomUUID();
 await q('insert into public.devices(id,owner_id,name) values($1,$2,$3)',[id,owner,'COMPACT MEMORY']);
 await q('insert into private.device_credentials(device_id,token_hash) values($1,$2)',[id,credential]);
 const t=Math.floor((Date.now()-120000)/60000)*60000;
 const memory={mem_total_kb:444272,mem_available_kb:180000,mem_free_kb:80000,cached_kb:70000,slab_kb:40000,sreclaimable_kb:10000,sunreclaim_kb:30000};
 const marker={_from_sample_columns:true};
 const make=(seq,gauges,detail)=>({...batch(seq).samples[0],...gauges,observed_at:new Date(t+seq*10000).toISOString(),detail});
 const compact=async sample=>(await q('select private.compact_sample_detail($1) d',[sample]))[0].d;
 assert.deepEqual(await compact(make(1,memory,{meminfo:memory,foo:true})),{meminfo:marker,foo:true});
 for(const info of [{...memory,extra:1},{...memory,cached_kb:1},{...memory,cached_kb:null},{...memory,cached_kb:'70000'}]){
  assert.deepEqual(await compact(make(1,memory,{meminfo:info})),{meminfo:info});
 }
 const send=async(samples)=>rpc('ingest_batch',[credential,batch(samples.at(-1).seq,{device_id:id,boot_id:session,clock_synced:true,samples})]);
 try{
  await send([make(1,memory,{meminfo:memory,foo:true})]);
  const raw=(await q('select * from public.metric_samples where device_id=$1 and seq=1',[id]))[0];
  assert.deepEqual(raw.detail,{meminfo:marker,foo:true});
  for(const [key,value] of Object.entries(memory))assert.equal(Number(raw[key]),value);
  assert.deepEqual((await q('select detail from public.device_latest where device_id=$1',[id]))[0].detail,{meminfo:memory,foo:true});
  const changed={...memory,cached_kb:90000};
  await send([make(2,changed,{bar:true})]);
  await db.exec("set role authenticated; set request.jwt.claim.sub='"+owner+"'");
  const snapshot=await rpc('historical_snapshot',[id,new Date(t),new Date(t+25000)]);
  assert.equal(Number(snapshot.seq),2);assert.deepEqual(snapshot.detail.meminfo,memory);
  await db.exec('reset role');
  await send([make(3,changed,{meminfo:marker})]);
  assert.deepEqual((await q('select detail from public.device_latest where device_id=$1',[id]))[0].detail.meminfo,changed);
  await db.exec("set role authenticated; set request.jwt.claim.sub='"+owner+"'");
  assert.deepEqual((await rpc('historical_snapshot',[id,new Date(t),new Date(t+35000)])).detail.meminfo,changed);
  await db.exec("set request.jwt.claim.sub='"+other+"'");
  await assert.rejects(rpc('historical_snapshot',[id,new Date(t),new Date(t+35000)]),/owned/i);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('bulk ingestion preserves duplicate precedence, watermarks, alert order and final receipts',async()=>{
 const id=crypto.randomUUID(),credential='d'.repeat(64),session=crypto.randomUUID();
 await q('insert into public.devices(id,owner_id,name) values($1,$2,$3)',[id,owner,'BULK INGEST FIXTURE']);
 await q('insert into private.device_credentials(device_id,token_hash) values($1,$2)',[id,credential]);
 const start=Math.floor((Date.now()-120000)/60000)*60000;
 const sample=(seq,uptime,cpu)=>({...batch(seq).samples[0],uptime_s:uptime,cpu_pct:cpu,observed_at:new Date(start+uptime*1000).toISOString()});
 const log=(seq,message)=>({seq,uptime_s:seq,observed_at:null,severity:3,service:'kernel',message,count:1,first_at:null,last_at:null});
 const b=batch(5,{device_id:id,boot_id:session,clock_synced:true,samples:[sample(4,40,40),sample(3,30,30),sample(3,20,20),sample(4,40,80),sample(5,50,50)],logs:[log(9,'ordinary'),log(9,'out of memory'),log(8,'ath11k restart')]});
 await db.exec(`create temporary table ingest_writes(relation_name text,operation text);
 create function pg_temp.track_ingest_write() returns trigger language plpgsql as $$begin
 insert into ingest_writes values(tg_table_name,tg_op);return null;end$$;
 create trigger test_ingest_write after insert or update on private.ingest_batches for each row execute function pg_temp.track_ingest_write();
 create trigger test_ingest_write after insert on public.metric_samples for each statement execute function pg_temp.track_ingest_write();
 create trigger test_ingest_write after insert on public.system_logs for each statement execute function pg_temp.track_ingest_write();`);
 try{
  assert.equal((await rpc('ingest_batch',[credential,b])).accepted,true);
  assert.deepEqual(await q('select seq::int,uptime_s,cpu_pct from public.metric_samples where device_id=$1 order by seq',[id]),[{seq:3,uptime_s:20,cpu_pct:20},{seq:4,uptime_s:40,cpu_pct:40},{seq:5,uptime_s:50,cpu_pct:50}]);
  assert.deepEqual(await q('select seq::int,message from public.system_logs where device_id=$1 order by seq',[id]),[{seq:8,message:'ath11k restart'},{seq:9,message:'ordinary'}]);
  assert.deepEqual((await q('select rule_key from public.alerts where device_id=$1',[id])).map(x=>x.rule_key),['ath11k:'+session]);
  assert.deepEqual(await q('select relation_name,operation from ingest_writes order by relation_name,operation'),[
   {relation_name:'ingest_batches',operation:'INSERT'},{relation_name:'metric_samples',operation:'INSERT'},{relation_name:'system_logs',operation:'INSERT'}]);
  assert.equal((await rpc('ingest_batch',[credential,b])).duplicate,true);
  await q('update public.boot_sessions set discarded_through_seq=5,discarded_log_through_seq=9 where device_id=$1',[id]);
  const late={...b,batch_id:crypto.randomUUID(),samples:[sample(2,10,99),sample(6,60,60)],logs:[log(7,'out of memory'),log(10,'normal')]};
  await rpc('ingest_batch',[credential,late]);
  assert.deepEqual((await q('select seq::int from public.metric_samples where device_id=$1 order by seq',[id])).map(x=>x.seq),[3,4,5,6]);
  assert.deepEqual((await q('select seq::int from public.system_logs where device_id=$1 order by seq',[id])).map(x=>x.seq),[8,9,10]);
  const before=(await q('select live_bytes from private.storage_budget'))[0].live_bytes;
  const invalid={...late,batch_id:crypto.randomUUID(),samples:[sample(7,70,70)],logs:[{...log(11,'invalid'),severity:9}]};
  await assert.rejects(rpc('ingest_batch',[credential,invalid]),/check constraint/i);
  assert.equal((await q('select live_bytes from private.storage_budget'))[0].live_bytes,before);
  assert.equal((await q('select count(*)::int n from public.metric_samples where device_id=$1 and seq=7',[id]))[0].n,0);
  assert.equal((await q('select count(*)::int n from private.ingest_batches where device_id=$1 and batch_id=$2',[id,invalid.batch_id]))[0].n,0);
  assert.equal((await q("select has_function_privilege('authenticated','private.account_storage_inserted_rows()','execute') allowed"))[0].allowed,false);
 }finally{
  await db.exec('drop trigger test_ingest_write on private.ingest_batches;drop trigger test_ingest_write on public.metric_samples;drop trigger test_ingest_write on public.system_logs;drop function pg_temp.track_ingest_write();drop table ingest_writes;');
  await q('delete from public.devices where id=$1',[id]);
 }
});

test('minute maintenance checks alerts but only runs retention every five minutes or under pressure',async()=>{
 await q("update private.maintenance_state set last_retention_at=now(),last_run_at=now() where singleton");
 const offline=(await q("insert into public.devices(owner_id,name,last_seen_at) values($1,'OFFLINE TICK',now()-interval '1 hour') returning id",[owner]))[0].id;
 try{
  assert.equal((await rpc('maintenance_tick',[])).retention_ran,false);
  assert.equal((await q("select count(*)::int n from public.alerts where device_id=$1 and rule_key='offline' and resolved_at is null",[offline]))[0].n,1);
 }finally{await q('delete from public.devices where id=$1',[offline]);}
 await q("update private.maintenance_state set last_retention_at=now()-interval '6 minutes' where singleton");
 assert.equal((await rpc('maintenance_tick',[])).retention_ran,true);
 assert.equal((await rpc('maintenance_tick',[])).retention_ran,false);
 assert.equal((await rpc('maintenance',[])).retention_ran,true);
 const before=(await q('select live_bytes from private.storage_budget'))[0].live_bytes;
 try{
  await q('update private.storage_budget set live_bytes=335544320 where singleton');
  assert.equal((await rpc('maintenance_tick',[])).retention_ran,true);
 }finally{await q('update private.storage_budget set live_bytes=$1 where singleton',[before]);}
 await db.exec("set role authenticated");
 try{await assert.rejects(rpc('maintenance_tick',[]),/permission denied/);}
 finally{await db.exec('reset role');}
});

test('billing day 8 in India splits a straddling interval and survives raw deletion',async()=>{
 const id=crypto.randomUUID(),credential='7'.repeat(64),session=crypto.randomUUID();
 await q("insert into public.devices(id,owner_id,name,config) values($1,$2,'BILLING FIXTURE','{\"billing_day\":8,\"billing_timezone\":\"Asia/Kolkata\"}')",[id,owner]);
 await q('insert into private.device_credentials(device_id,token_hash) values($1,$2)',[id,credential]);
 try{
  // The 8th starts at 18:30 UTC on the 7th.
  const boundary=new Date();
  boundary.setUTCDate(7);boundary.setUTCHours(18,30,0,0);
  if(boundary.getTime()>Date.now()-60000)boundary.setUTCMonth(boundary.getUTCMonth()-1);
  const t=boundary.getTime();
  const sample={...batch(1).samples[0],observed_at:new Date(t+5000).toISOString(),interfaces:[{name:'wan',role:'wan',rx_bytes:'1000',tx_bytes:'200',rx_delta:1000,tx_delta:200,elapsed_s:10,reset:false}]};
  // Test the billing accumulator directly for a historical fixture; live ingest
  // intentionally rejects stale wall clocks and substitutes receipt-derived time.
  await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,interfaces) values($1,$2,1,$3,10,$4::jsonb)',[id,session,new Date(t+5000),JSON.stringify(sample.interfaces)]);
  await q('select private.accumulate_billing(array[s]) from public.metric_samples s where device_id=$1',[id]);
  const result=await rpc('billing_usage',[id,new Date(t+60000)]);
  assert.equal(result.cycle_start,new Date(t+19800000).toISOString().slice(0,10));
  assert.equal(Number(result.current[0].rx_bytes),500);
  assert.equal(Number(result.previous[0].rx_bytes),500);
  assert.equal(Number(result.current[0].tx_bytes),100);
  const daily=await q('select * from public.billing_daily($1,$2,$3) order by day',[id,new Date(t-86400000+19800000).toISOString().slice(0,10),result.cycle_start]);
  assert.deepEqual(daily.map(r=>Number(r.rx_bytes)),[500,500]);
  assert.ok(Number(result.current[0].uncertain_intervals)>0);
  await q('delete from public.metric_samples where device_id=$1',[id]);
  assert.deepEqual(await rpc('billing_usage',[id,new Date(t+60000)]),result);
  await db.exec("set role authenticated; set request.jwt.claim.sub='"+other+"'");
  await assert.rejects(rpc('billing_usage',[id,new Date(t+60000)]),/owned/i);
  await db.exec("set request.jwt.claim.sub='"+owner+"'");
  assert.equal(Number((await rpc('billing_usage',[id,new Date(t+60000)])).current[0].rx_bytes),500);
  await db.exec('reset role');
  await q("update public.devices set config='{\"billing_day\":31,\"billing_timezone\":\"UTC\"}' where id=$1",[id]);
  const year=new Date().getUTCFullYear();
  const march=new Date(Date.UTC(year,2,15));
  const asOf=march.getTime()>Date.now()?new Date(Date.UTC(year-1,2,15)):march;
  if(Date.now()-asOf.getTime()<400*86400000) {
   const monthEnd=await rpc('billing_usage',[id,asOf]);
   assert.equal(monthEnd.cycle_start,new Date(Date.UTC(asOf.getUTCFullYear(),2,0)).toISOString().slice(0,10));
   assert.equal(monthEnd.cycle_end,asOf.getUTCFullYear()+'-03-31');
  }
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('incremental history retains the selected full-window resolution and owner isolation',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'TAIL FIXTURE') returning id",[owner]))[0].id;
 const t=Math.floor(Date.now()/900000)*900000-900000;
 try{
  for(const [seq,offset] of [[1,-60],[2,60],[3,120]]){
   await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct) values($1,$2,$3,$4,$5,$6)',[id,boot,seq,new Date(t+offset*1000),seq*10,seq*10]);
   await q('select private.accumulate_sample(s) from public.metric_samples s where device_id=$1 and seq=$2',[id,seq]);
  }
  await db.exec("set role authenticated;set request.jwt.claim.sub='"+owner+"'");
  const from=new Date(t-3*86400000),to=new Date(t+300000),tail=new Date(t+120000);
  const whole=await rpc('history',[id,from,to]);
  const delta=await rpc('history_tail',[id,from,to,tail]);
  assert.equal(whole.length,2);assert.equal(delta.length,1);assert.deepEqual(delta,whole.slice(1));
  await db.exec("set request.jwt.claim.sub='"+other+"'");
  await assert.rejects(rpc('history_tail',[id,from,to,tail]),/owned/i);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('quota breach survives an incomplete ledger, closes at a new cycle, and clears when disabled',async()=>{
 const id=(await q(`insert into public.devices(owner_id,name,config) values($1,'PARTIAL QUOTA','{"monthly_quota_gb":1}') returning id`,[owner]))[0].id;
 try{
  await q("select private.set_alert($1,'monthly_quota',true,'Existing quota breach')",[id]);
  await rpc('maintenance_tick',[]);
  assert.equal((await q("select count(*)::int n from public.alerts where device_id=$1 and rule_key='monthly_quota' and resolved_at is null",[id]))[0].n,1);
  // A previous cycle is unambiguously over even when the replacement ledger is empty.
  await q("update public.alerts set opened_at=now()-interval '40 days' where device_id=$1 and rule_key='monthly_quota' and resolved_at is null",[id]);
  await rpc('maintenance_tick',[]);
  assert.equal((await q("select count(*)::int n from public.alerts where device_id=$1 and rule_key='monthly_quota' and resolved_at is null",[id]))[0].n,0);
  await q("select private.set_alert($1,'monthly_quota',true,'New cycle breach')",[id]);
  assert.equal((await q("select count(*)::int n from public.alerts where device_id=$1 and rule_key='monthly_quota' and resolved_at is null",[id]))[0].n,1);
  await q(`update public.devices set config=config||'{"monthly_quota_gb":0}' where id=$1`,[id]);
  await rpc('maintenance_tick',[]);
  assert.equal((await q("select count(*)::int n from public.alerts where device_id=$1 and rule_key='monthly_quota' and resolved_at is null",[id]))[0].n,0);
 }finally{await q('delete from public.devices where id=$1',[id]);}
});

test('adaptive sampling and legacy configured upload both avoid false offline alerts',async()=>{
 const id=(await q(`insert into public.devices(owner_id,name,last_seen_at,config) values($1,'FRESHNESS',now()-interval '4 minutes','{"sample_interval":10,"upload_interval":60}') returning id`,[owner]))[0].id;
 try{
  await q(`insert into public.device_latest(device_id,boot_id,seq,received_at,uptime_s,detail) values($1,$2,1,now(),10,'{"cadence":{"sample_s":300,"upload_s":60}}')`,[id,boot]);
  const opened=async()=>Number((await q("select count(*) n from public.alerts where device_id=$1 and rule_key='offline' and resolved_at is null",[id]))[0].n);
  await rpc('maintenance_tick',[]);assert.equal(await opened(),0);
  await q("update public.devices set last_seen_at=now()-interval '16 minutes' where id=$1",[id]);
  await rpc('maintenance_tick',[]);assert.equal(await opened(),1);
  await q('delete from public.device_latest where device_id=$1',[id]);
  await q(`update public.devices set config='{"sample_interval":10,"upload_interval":900}',last_seen_at=now()-interval '10 minutes' where id=$1`,[id]);
  await rpc('maintenance_tick',[]);assert.equal(await opened(),0);
 }finally{await q('delete from public.devices where id=$1',[id]);}
});

test('billing timezone follows the current router zone with explicit overrides and UTC fallback',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'ZONE') returning id",[owner]))[0].id;
 try {
  const actual=async()=> (await q('select public.effective_billing_timezone($1) zone',[id]))[0].zone;
  assert.equal(await actual(),'UTC');
  await q(`insert into public.device_latest(device_id,boot_id,seq,received_at,uptime_s,detail) values($1,$2,1,now(),10,'{"router_timezone":"Asia/Kolkata"}')`,[id,boot]);
  assert.equal(await actual(),'Asia/Kolkata');
  const usage=await rpc('billing_usage',[id,new Date()]);
  assert.equal(usage.timezone,'Asia/Kolkata');
  await q(`update public.devices set config=config||'{"billing_timezone":"America/New_York"}' where id=$1`,[id]);
  assert.equal(await actual(),'America/New_York');
  await q(`update public.devices set config=config||'{"billing_timezone":"utc"}' where id=$1`,[id]);
  assert.equal(await actual(),'UTC');
  assert.equal((await rpc('billing_usage',[id,new Date()])).timezone,'UTC');
  await q(`update public.devices set config=config||'{"billing_timezone":"router"}' where id=$1`,[id]);
  await q(`update public.device_latest set detail='{"router_timezone":"invalid/zone"}' where device_id=$1`,[id]);
  assert.equal(await actual(),'UTC');
  await db.exec("set role authenticated; set request.jwt.claim.sub='"+other+"'");
  await assert.rejects(q('select public.effective_billing_timezone($1)',[id]),/owned/i);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});


test('quota increases respect the highest observed breach despite missing ledger rows',async()=>{
 const id=(await q(`insert into public.devices(owner_id,name,config) values($1,'QUOTA EVIDENCE','{"monthly_quota_gb":1,"billing_timezone":"UTC"}') returning id`,[owner]))[0].id;
 try{
  const active=async()=>Number((await q("select count(*) n from public.alerts where device_id=$1 and rule_key='monthly_quota' and resolved_at is null",[id]))[0].n);
  await q(`insert into public.bandwidth_buckets(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s,uncertain_intervals)
   values($1,date_bin(interval '15 minutes',now(),'2000-01-01 UTC'::timestamptz),'wan','wan',2000000000,0,60,1)`,[id]);
  await rpc('maintenance_tick',[]);assert.equal(await active(),1);
  await q('delete from public.bandwidth_buckets where device_id=$1',[id]);
  await rpc('maintenance_tick',[]);assert.equal(await active(),1);
  await q(`update public.devices set config=config||'{"monthly_quota_gb":1.5}' where id=$1`,[id]);
  await rpc('maintenance_tick',[]);assert.equal(await active(),1);
  await q(`update public.devices set config=config||'{"monthly_quota_gb":100}' where id=$1`,[id]);
  await rpc('maintenance_tick',[]);assert.equal(await active(),0);
  await q(`update public.devices set config=config||'{"monthly_quota_gb":1}' where id=$1`,[id]);
  await rpc('maintenance_tick',[]);assert.equal(await active(),1);
 }finally{await q('delete from public.devices where id=$1',[id]);}
});

test('imported UTC history reconciles frozen overlap once, excludes ambiguous cycle edges and stays owner-only',async()=>{
 const id=(await q("insert into public.devices(owner_id,name,config) values($1,'IMPORTED',jsonb_build_object('billing_timezone','UTC','billing_day',1)) returning id",[owner]))[0].id;
 const now=new Date(),day=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-1)),dayText=day.toISOString().slice(0,10);
 const cutoff=new Date(day.getTime()+12*3600000),bucket=new Date(day.getTime()+3600000);
 // Choose a cycle containing the previous UTC date even on the first of a month.
 const asOf=new Date(day.getTime()+18*3600000);
 try{
  await q("insert into public.bandwidth_buckets(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s,uncertain_intervals) values($1,$2,'wan','wan',150,35,600,1)",[id,bucket]);
  await db.exec('begin');
  await q("insert into public.bandwidth_history_days(device_id,day,interface_name,role,rx_bytes,tx_bytes,coverage_s,cutover_at,recovered_rx_bytes,recovered_tx_bytes) values($1,$2,'wan','wan',400,80,800,$3,100,30)",[id,dayText,cutoff]);
  const usage=await rpc('billing_usage',[id,asOf]);
  assert.equal(Number(usage.current[0].rx_bytes),450);
  assert.equal(Number(usage.current[0].tx_bytes),85);
  assert.equal(Number(usage.current[0].historical_days),1);
  assert.equal(Number(usage.current[0].historical_rx_adjustment),300);
  assert.equal(Number(usage.current[0].unallocated_history_days),0);
  await db.exec("set local role authenticated; set local request.jwt.claim.sub='"+other+"'");
  assert.equal((await q('select * from public.bandwidth_history_days')).length,0);
  await db.exec("reset role; set local request.jwt.claim.sub='"+owner+"'");
  await db.exec('set local role authenticated');
  assert.equal((await q('select * from public.bandwidth_history_days where device_id=$1',[id])).length,1);
  await db.exec('reset role');
  // The first day of an offset billing cycle may overlap but cannot be split.
  await q("update public.devices set config=jsonb_build_object('billing_timezone','America/New_York','billing_day',$2::int) where id=$1",[id,day.getUTCDate()]);
  const boundary=await rpc('billing_usage',[id,asOf]);
  assert.equal(Number(boundary.current[0].historical_days),0);
  assert.equal(Number(boundary.current[0].unallocated_history_days),1);
  await db.exec('rollback');
 }finally{await db.exec('reset role');await db.exec('rollback');await q('delete from public.devices where id=$1',[id]);}
});

test('historical sparse snapshot retains same-boot fragments but never reads before range or beyond anchor',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'SPARSE HISTORY') returning id",[owner]))[0].id;
 const oldBoot='10000000-0000-4000-8000-000000000009', now=Date.now(),time=(offset)=>new Date(now+offset*1000);
 const insert=async(b,seq,offset,detail)=>q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,detail) values($1,$2,$3,$4,$5,$6)',[id,b,seq,time(offset),seq*10,JSON.stringify(detail)]);
 try{
  await insert(boot,1,-200,{outside:true});
  await insert(oldBoot,2,-100,{foreign_boot:true});
  await insert(boot,3,-80,{wifi:{radios:[{name:'wlan0'}]},wifi_uptime_s:30,memory:{old:true}});
  await insert(boot,4,-50,{memory:{new:true},detail_uptime_s:40,cpu:{cores:{cpu0:7}},cpu_uptime_s:40});
  await insert(boot,5,-30,{cpu:{cores:{cpu0:3}}});
  await insert(boot,6,-5,{future:true});
  await db.exec("set role authenticated; set request.jwt.claim.sub='"+owner+"'");
  const snap=await rpc('historical_snapshot',[id,time(-120),time(-10)]);
  assert.equal(Number(snap.seq),5);assert.deepEqual(snap.detail.wifi,{radios:[{name:'wlan0'}]});
  assert.deepEqual(snap.detail.memory,{new:true});assert.equal(snap.detail.wifi_uptime_s,30);assert.deepEqual(snap.detail.cpu,{cores:{cpu0:3}});assert.equal('cpu_uptime_s' in snap.detail,false);
  for(const key of ['outside','foreign_boot','future'])assert.equal(key in snap.detail,false);
  assert.equal(await rpc('historical_snapshot',[id,time(-300),time(-250)]),null);
  await db.exec("set request.jwt.claim.sub='"+other+"'");
  await assert.rejects(rpc('historical_snapshot',[id,time(-120),time(-10)]),/owned/i);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('historical snapshot key selection preserves nulls, unknown fields and observation ordering',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'SNAPSHOT KEY FIXTURE') returning id",[owner]))[0].id;
 const now=Date.now(),time=offset=>new Date(now+offset*1000);
 const insert=(seq,offset,uptime,detail)=>q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,detail) values($1,$2,$3,$4,$5,$6)',[id,boot,seq,time(offset),uptime,JSON.stringify(detail)]);
 try{
  await insert(1,-7300,10,{expired:true});
  await insert(2,-7190,20,{at_boundary:true});
  await insert(3,-100,100,{custom:{v:1},nullable:1,legacy:true});
  await insert(4,-80,200,{custom:{v:2},nullable:null});
  await insert(5,-70,150,{custom:{v:3},another:42});
  await insert(6,-60,200,{custom:{v:4}});
  await insert(7,-50,500,{future_uptime:true});
  await insert(8,-40,300,['non-object']);
  await insert(9,-30,350,{anchor:true});
  await insert(10,-45,340,{future_seq:true});
  await db.exec("set role authenticated; set request.jwt.claim.sub='"+owner+"'");
  const snap=await rpc('historical_snapshot',[id,time(-8000),time(-20)]);
  assert.equal(Number(snap.seq),9);
  assert.deepEqual(snap.detail,{at_boundary:true,custom:{v:4},nullable:null,legacy:true,another:42,anchor:true});
  const short=await rpc('historical_snapshot',[id,time(-90),time(-20)]);
  assert.deepEqual(short.detail,{custom:{v:4},nullable:null,another:42,anchor:true});
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('historical billing includes a completed imported day before a later cutover, not an incomplete source day',async()=>{
 const id=(await q("insert into public.devices(owner_id,name,config) values($1,'HISTORICAL AS OF',jsonb_build_object('billing_timezone','UTC','billing_day',1)) returning id",[owner]))[0].id;
 const day=new Date(Date.now()-4*86400000);day.setUTCHours(0,0,0,0);
 const cutoff=new Date(day.getTime()+3*86400000+3600000);
 try{
  await q("insert into public.bandwidth_buckets(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s,uncertain_intervals) values($1,$2,'wan','wan',100,30,600,1)",[id,new Date(day.getTime()+3600000)]);
  await q("insert into public.bandwidth_history_days(device_id,day,interface_name,role,rx_bytes,tx_bytes,coverage_s,cutover_at,recovered_rx_bytes,recovered_tx_bytes) values($1,$2,'wan','wan',400,80,800,$3,100,30)",[id,day.toISOString().slice(0,10),cutoff]);
  const completed=await rpc('billing_usage',[id,new Date(day.getTime()+86400000-1+1)]);
  const dayCycle=completed.current.length?completed.current:completed.previous;
  assert.equal(Number(dayCycle[0].rx_bytes),400);
  assert.equal(Number(dayCycle[0].tx_bytes),80);
  const partial=await rpc('billing_usage',[id,new Date(day.getTime()+12*3600000)]);
  assert.equal(Number(partial.current[0].rx_bytes),100);
  assert.equal(Number(partial.current[0].unallocated_history_days),1);
 }finally{await q('delete from public.devices where id=$1',[id]);}
});

test('owner-scoped shaper history projects sparse qdisc observations without exposing other devices',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'SQM HISTORY TEST') returning id",[owner]))[0].id;
 const qdiscs=[{kind:'cake',interface:'wan',handle:'1:',bandwidth_bps:25000000,rate_mode:'limited'}];
 const now=Date.now();
 try{
  await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,detail) values($1,$2,1,$3,30,$4)',[id,boot,new Date(now-10000),JSON.stringify({qdisc_uptime_s:29,qdisc_status:'observed',qdiscs,unrelated:'not selected'})]);
  await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,detail) values($1,$2,2,$3,35,$4)',[id,boot,new Date(now-5000),JSON.stringify({cpu:{cores:{cpu0:1}}})]);
  const projected=()=>q("select detail->'qdiscs' as qdiscs,detail->>'qdisc_status' as qdisc_status,detail->'qdisc_uptime_s' as qdisc_uptime_s from public.metric_samples where device_id=$1 and effective_at >= $2 and effective_at < $3 and detail->>'qdisc_uptime_s' is not null order by effective_at desc limit 481",[id,new Date(now-3600000),new Date(now)]);
  await db.exec("set role authenticated; set request.jwt.claim.sub='"+owner+"'");
  assert.deepEqual(await projected(),[{qdiscs,qdisc_status:'observed',qdisc_uptime_s:29}]);
  await db.exec("set request.jwt.claim.sub='"+other+"'");
  assert.deepEqual(await projected(),[]);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('service resource history uses existing owner-scoped raw samples without schema changes',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'SERVICE HISTORY TEST') returning id",[owner]))[0].id;
 const service_resources={rows:[{name:'nicx-telemetry',cpu_pct:0,memory_bytes:4096,memory_state:'active'}]};
 const now=Date.now();
 try{
  await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,detail) values($1,$2,1,$3,30,$4)',[id,boot,new Date(now-10000),JSON.stringify({service_resources_uptime_s:29,service_resources,unrelated:'not selected'})]);
  await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,detail) values($1,$2,2,$3,35,$4)',[id,boot,new Date(now-5000),JSON.stringify({cpu:{cores:{cpu0:1}}})]);
  const projected=()=>q("select detail->'service_resources' as service_resources,detail->'service_resources_uptime_s' as service_resources_uptime_s from public.metric_samples where device_id=$1 and effective_at >= $2 and effective_at < $3 and detail->>'service_resources_uptime_s' is not null order by effective_at desc limit 481",[id,new Date(now-7200000),new Date(now)]);
  await db.exec("set role authenticated; set request.jwt.claim.sub='"+owner+"'");
  assert.deepEqual(await projected(),[{service_resources,service_resources_uptime_s:29}]);
  await db.exec("set request.jwt.claim.sub='"+other+"'");
  assert.deepEqual(await projected(),[]);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('historical billing omits a mixed cutoff bucket instead of counting later traffic',async()=>{
 const id=(await q("insert into public.devices(owner_id,name,config) values($1,'CUTOFF TEST',jsonb_build_object('billing_timezone','UTC','billing_day',1)) returning id",[owner]))[0].id;
 const anchor=new Date(Date.now()-2*86400000);
 const start=Date.UTC(anchor.getUTCFullYear(),anchor.getUTCMonth(),anchor.getUTCDate(),12,0);
 try{
  await q("insert into public.bandwidth_buckets(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s,latest_interval_end) values($1,$2,'wan','wan',100,50,60,$3),($1,$4,'wan','wan',900,450,60,$5)",[id,new Date(start-900000),new Date(start-60000),new Date(start),new Date(start+600000)]);
  const early=await rpc('billing_usage',[id,new Date(start+120000)]);
  assert.equal(Number(early.current[0].rx_bytes),100);assert.equal(Number(early.current[0].cutoff_omitted_buckets),1);
  const late=await rpc('billing_usage',[id,new Date(start+700000)]);
  assert.equal(Number(late.current[0].rx_bytes),1000);assert.equal(Number(late.current[0].cutoff_omitted_buckets),0);
 }finally{await q('delete from public.devices where id=$1',[id]);}
});

test('CPU history exposes complete validated observation windows separately from sample means',async()=>{
 const id=crypto.randomUUID(),credential='9'.repeat(64),session=crypto.randomUUID();
 await q('insert into public.devices(id,owner_id,name) values($1,$2,$3)',[id,owner,'CPU WEIGHT FIXTURE']);
 await q('insert into private.device_credentials(device_id,token_hash) values($1,$2)',[id,credential]);
 const start=Math.floor((Date.now()-7200000)/60000)*60000;
 const make=(seq,end,pct,window)=>({...batch(seq).samples[0],uptime_s:300+end,
  observed_at:new Date(start+end*1000).toISOString(),cpu_pct:pct,
  detail:window===undefined?{}:{cpu:{window_s:window},cpu_uptime_s:300+end}});
 const send=async(samples)=>rpc('ingest_batch',[credential,batch(samples.at(-1).seq,{device_id:id,boot_id:session,clock_synced:true,samples})]);
 const from=new Date(start-4*3600000),to=new Date(start+180000);
 try {
  await send([make(1,10,20,10),make(2,40,95,30),make(3,70,20,undefined),make(4,100,95,30)]);
  await db.exec("select set_config('request.jwt.claim.sub','"+owner+"',false)");
  let hist=await rpc('history',[id,from,to]);
  assert.equal(hist.length,2);
  assert.equal(Number(hist[0].cpu_pct),57.5);
  assert.equal(Number(hist[0].cpu_interval_avg),76.25);
  assert.equal(hist[0].cpu_window_s,40);
  assert.equal(Number(hist[1].cpu_pct),57.5);
  assert.equal(hist[1].cpu_interval_avg,null);
  const tail=await rpc('history_tail',[id,from,to,new Date(start)]);
  assert.deepEqual(tail,hist);
  // Frozen tier selection may deliberately choose a coarser tier to cover
  // earlier retained buckets; compare raw results over identical bounds.
  const frozen=await rpc('history_frozen',[id,new Date(start),to]);
  assert.deepEqual(frozen,await rpc('history',[id,new Date(start),to]));
  const raw=await rpc('history',[id,new Date(start),to]);
  assert.equal(raw[0].cpu_window_s,10);
  assert.equal(raw[0].cpu_interval_avg,20);
  await send([make(5,50,50,-1)]);
  hist=await rpc('history',[id,from,to]);
  assert.equal(hist[1].cpu_interval_avg,null);
  assert.equal(hist[0].cpu_interval_avg,null);
  assert.equal(Number(hist[0].cpu_pct),55);
  assert.equal(Number(hist[1].cpu_pct),57.5);
  await q('delete from public.metric_samples where device_id=$1',[id]);
  const retained=await rpc('history',[id,from,to]);
  assert.deepEqual(retained,hist);
 }finally{await q('delete from public.devices where id=$1',[id]);}
});

test('legacy billing cutoff excludes possible cross-boundary contributions',async()=>{
 const id=crypto.randomUUID(),credential='7'.repeat(64),session=crypto.randomUUID();
 const t=new Date(Date.now()-2*86400000), start=Date.UTC(t.getUTCFullYear(),t.getUTCMonth(),t.getUTCDate(),12,0);
 await q("insert into public.devices(id,owner_id,name,config) values($1,$2,'LEGACY BILLING',jsonb_build_object('billing_timezone','UTC','billing_day',1))",[id,owner]);
 await q('insert into private.device_credentials(device_id,token_hash) values($1,$2)',[id,credential]);
 try{
  await q("insert into public.bandwidth_buckets(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s) values($1,$2,'wan','wan',100,50,60)",[id,new Date(start)]);
  const payload=batch(1,{device_id:id,boot_id:session,clock_synced:true});
  Object.assign(payload.samples[0],{uptime_s:1000,observed_at:new Date(start+901000).toISOString(),interfaces:[{name:'wan',role:'wan',rx_bytes:'1000',tx_bytes:'1000',rx_delta:900,tx_delta:900,elapsed_s:900,reset:false}]});
  await rpc('ingest_batch',[credential,payload]);
  await db.exec("select set_config('request.jwt.claim.sub','"+owner+"',false)");
  const early=await rpc('billing_usage',[id,new Date(start+900000)]);
  assert.equal(early.current[0].rx_bytes,null);
  assert.ok(Number(early.current[0].cutoff_omitted_buckets)>0);
  const later=await rpc('billing_usage',[id,new Date(start+1800000)]);
  assert.equal(Number(later.current[0].rx_bytes),1000);
 }finally{await q('delete from public.devices where id=$1',[id]);}
});

test('frozen history chooses retained raw and rollup tiers independently of wall-clock age',async()=>{
 const id=(await q("insert into public.devices(owner_id,name) values($1,'FROZEN HISTORY FIXTURE') returning id",[owner]))[0].id;
 const t=Date.UTC(2024,5,15,12,0), time=(sec)=>new Date(t+sec*1000);
 try{
  for(const [seq,offset,cpu] of [[1,10,20],[2,70,80]]){
   await q('insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct) values($1,$2,$3,$4,$5,$6)',[id,boot,seq,time(offset),offset,cpu]);
   await q('select private.accumulate_sample(s) from public.metric_samples s where device_id=$1 and seq=$2',[id,seq]);
  }
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${owner}'`);
  const raw=await rpc('history_frozen',[id,time(0),time(120)]);
  assert.deepEqual(raw.map(x=>[new Date(x.bucket).valueOf(),x.cpu_pct]),[[+time(10),20],[+time(70),80]]);
  const retained=await rpc('raw_retention',[id]);
  assert.equal(Number(retained.sample_count),2);
  assert.equal(+new Date(retained.first_effective_at),+time(10));
  assert.equal(+new Date(retained.last_effective_at),+time(70));
  await db.exec('reset role');
  await q('delete from public.metric_samples where device_id=$1 and seq=1',[id]);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${owner}'`);
  const minute=await rpc('history_frozen',[id,time(0),time(120)]);
  assert.deepEqual(minute.map(x=>[+new Date(x.bucket),x.cpu_pct]),[[+time(0),20],[+time(60),80]]);
  await db.exec('reset role');
  await q('delete from public.metric_rollups where device_id=$1 and resolution_s=60',[id]);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${owner}'`);
  const coarse=await rpc('history_frozen',[id,time(0),time(120)]);
  assert.equal(coarse.length,1);
  assert.equal(coarse[0].cpu_pct,50);
  assert.equal(Number(coarse[0].sample_count),2);
  await db.exec(`set request.jwt.claim.sub='${other}'`);
  await assert.rejects(rpc('history_frozen',[id,time(0),time(120)]),{code:'42501'});
  await assert.rejects(rpc('raw_retention',[id]),{code:'42501'});
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});
test('notification eligibility is opt-in, owner-scoped, age-limited and never replays pre-opt-in incidents',async()=>{
 const a=(await q("insert into public.devices(owner_id,name) values($1,'NOTIFY A') returning id",[owner]))[0].id;
 const b=(await q("insert into public.devices(owner_id,name,notification_enabled_at) values($1,'NOTIFY B',now()-interval '1 second') returning id",[other]))[0].id;
 const count=async(id)=>(await q('select count(*)::int n from private.notification_queue where device_id=$1',[id]))[0].n;
 const open=async(id,key)=>q("select private.set_alert($1,$2,true,'fixture')",[id,key]);
 try{
  await open(a,'before');
  assert.equal(await count(a),0);
  assert.equal((await q('select count(*)::int n from public.alerts where device_id=$1',[a]))[0].n,1);
  await rpc('set_notification_preference',[a,owner,true]);
  // Deliberately model an indistinguishable timestamp at the consent boundary.
  await q("update public.alerts set opened_at=(select notification_enabled_at from public.devices where id=$1) where device_id=$1 and rule_key='before'",[a]);
  await q("select private.set_alert($1,'before',false,'recovered')",[a]);
  assert.equal(await count(a),0);
  const enabledAt=(await q('select notification_enabled_at,config from public.devices where id=$1',[a]))[0];
  await rpc('set_notification_preference',[a,owner,true]);
  assert.deepEqual((await q('select notification_enabled_at,config from public.devices where id=$1',[a]))[0],enabledAt);
  assert.equal('notifications_enabled' in enabledAt.config,false);
  await assert.rejects(rpc('set_notification_preference',[a,other,false]),{code:'42501'});
  await new Promise(resolve=>setTimeout(resolve,10));
  await open(a,'eligible');
  await open(a,'expired');
  await q("update private.notification_queue set created_at=now()-interval '25 hours' where device_id=$1 and alert_id=(select id from public.alerts where device_id=$1 and rule_key='expired')",[a]);
  await open(b,'other-owner');
  assert.equal(await count(b),1);
  const claimed=await rpc('claim_notification_attempts',[50,owner]);
  assert.ok(claimed.some(n=>n.device_id===a));
  assert.ok(claimed.every(n=>n.owner_id===owner));
  assert.equal(claimed.filter(n=>n.device_id===a).length,1);
  const otherRows=await rpc('claim_notification_attempts',[50,other]);
  assert.deepEqual(otherRows.map(n=>n.device_id),[b]);
  assert.deepEqual(await rpc('claim_notification_attempts',[50]),[]);
  await rpc('set_notification_preference',[a,owner,false]);
  await open(a,'disabled');
  assert.equal(await count(a),2);
  await rpc('set_notification_preference',[a,owner,true]);
  await q("update private.notification_queue set claimed_until=null,available_at=now(),created_at=(select notification_enabled_at from public.devices where id=$1) where device_id=$1",[a]);
  assert.ok((await rpc('claim_notification_attempts',[50,owner])).every(n=>n.device_id!==a));
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${owner}'`);
  await assert.rejects(rpc('claim_notification_attempts',[50,owner]),/permission denied/);
  await assert.rejects(rpc('set_notification_preference',[a,owner,true]),/permission denied/);
 }finally{await db.exec('reset role');await q('delete from public.devices where id in ($1,$2)',[a,b]);}
});

test('billing remains readable at an old retained contact date',async()=>{
 const t=new Date('2024-06-15T12:00:00Z'),cutoff=new Date(+t+3600000);
 const id=(await q("insert into public.devices(owner_id,name,last_seen_at,config) values($1,'OLD BILLING',$2,jsonb_build_object('billing_timezone','UTC')) returning id",[owner,cutoff]))[0].id;
 try{
  await q("insert into public.bandwidth_buckets(device_id,bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s,latest_interval_end) values($1,$2,'wan','wan',100,50,60,$3)",[id,t,new Date(+t+60000)]);
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${owner}'`);
  const billing=await rpc('billing_usage',[id,cutoff]);
  assert.equal(billing.cycle_start,'2024-06-01');
  assert.equal(Number(billing.current[0].rx_bytes),100);
 }finally{await db.exec('reset role');await q('delete from public.devices where id=$1',[id]);}
});

test('populated pre-integration database can be upgraded and restored without losing retained ledgers or receipts',async()=>{
 const old=new PGlite();
 let restored;
 const migrations=new URL('../../supabase/migrations/',import.meta.url);
 const files=readdirSync(migrations).filter(n=>n.endsWith('.sql')&&!n.endsWith('_cron.sql')).sort();
 const cut='20261129172712_historical_billing_as_of.sql';
 const run=async(database,sql,args=[]) => (await database.query(sql,args)).rows;
 const state=async(database,id)=>({
  samples:await run(database,'select seq,cpu_pct,effective_at,detail from public.metric_samples where device_id=$1 order by seq',[id]),
  rollups:await run(database,'select resolution_s,bucket,sample_count,cpu_sum,cpu_count,rx_bytes,tx_bytes from public.metric_rollups where device_id=$1 order by resolution_s,bucket',[id]),
  billing:await run(database,'select bucket,role,interface_name,rx_bytes,tx_bytes,coverage_s from public.bandwidth_buckets where device_id=$1 order by bucket,role,interface_name',[id]),
  receipts:await run(database,'select batch_id,payload_hash,diagnostics_accepted from private.ingest_batches where device_id=$1 order by batch_id',[id])
 });
 try{
  await old.exec(platformSql);
  for(const f of files.filter(n=>n<=cut))await old.exec(readFileSync(new URL(f,migrations),'utf8'));
  const id=(await run(old,"insert into public.devices(owner_id,name) values($1,'UPGRADE FIXTURE') returning id",[owner]))[0].id;
  const legacy=(await run(old,"insert into public.devices(owner_id,name) values($1,'PRUNED FIXTURE') returning id",[owner]))[0].id;
  await run(old,'insert into private.device_credentials(device_id,token_hash) values($1,$2)',[id,'6'.repeat(64)]);
  await run(old,'insert into public.device_latest(device_id,boot_id,seq,received_at,uptime_s) values($1,$2,1,now(),10)',[legacy,boot]);
  const payload=batch(1,{device_id:id,boot_id:boot,clock_synced:true});
  const observed=new Date(Date.now()-3600000).toISOString();
  Object.assign(payload.samples[0],{observed_at:observed,cpu_pct:42});
  const ingest=async(database,body)=>(await run(database,'select public.ingest_batch($1,$2) as result',['6'.repeat(64),body]))[0].result;
  assert.equal((await ingest(old,payload)).accepted,true);
  const baseline=await state(old,id);
  assert.equal(baseline.samples.length,1);
  assert.equal(baseline.rollups.length,4);
  assert.ok(baseline.billing.length>0);
  const backup=await old.dumpDataDir('gzip');
  for(const f of files.filter(n=>n>cut))await old.exec(readFileSync(new URL(f,migrations),'utf8'));
  assert.deepEqual(await state(old,id),baseline);
  const upgraded=(await run(old,'select effective_at from public.device_latest where device_id=$1',[id]))[0];
  assert.equal(+new Date(upgraded.effective_at),+new Date(observed));
  assert.equal((await run(old,'select effective_at from public.device_latest where device_id=$1',[legacy]))[0].effective_at,null);
  assert.equal((await ingest(old,payload)).duplicate,true);
  assert.deepEqual(await state(old,id),baseline);
  // The unchanged legacy wire envelope still ingests after the schema upgrade.
  const newer=batch(2,{device_id:id,boot_id:boot,clock_synced:false});
  assert.equal((await ingest(old,newer)).accepted,true);
  const latest=(await run(old,'select l.effective_at,s.effective_at as raw_time from public.device_latest l join public.metric_samples s using(device_id,boot_id,seq) where l.device_id=$1',[id]))[0];
  assert.deepEqual(latest.effective_at,latest.raw_time);
  restored=new PGlite({loadDataDir:backup});
  assert.deepEqual(await state(restored,id),baseline);
  assert.equal((await ingest(restored,payload)).duplicate,true);
  assert.deepEqual(await state(restored,id),baseline);
  assert.equal((await run(restored,"select count(*)::int n from information_schema.columns where table_schema='public' and table_name='device_latest' and column_name='effective_at'"))[0].n,0);
 }finally{await restored?.close();await old.close();}
});

test('hosted smoke checks both maintenance policies and new RPC grants without mutation',async()=>{
 const local=new PGlite();
 const migrations=new URL('../../supabase/migrations/',import.meta.url);
 try{
  await local.exec(platformSql);
  await local.exec('create publication supabase_realtime; create schema cron; create table cron.job(jobname text,active boolean,schedule text);');
  for(const file of readdirSync(migrations).filter(name=>name.endsWith('.sql')&&!name.endsWith('_cron.sql')).sort()){
   await local.exec(readFileSync(new URL(file,migrations),'utf8'));
  }
  await local.exec("insert into cron.job values ('nicx-router-maintenance',true,'* * * * *'),('nicx-router-cron-log-retention',true,'17 3 * * *')");
  const stable=readFileSync(new URL('hosted-smoke.sql',import.meta.url),'utf8');
  const beta=stable.replace("nicx.smoke_channel = 'stable'","nicx.smoke_channel = 'beta'");
  const run=async(sql)=>{try{await local.exec(sql);}catch(error){await local.exec('rollback');throw error;}};
  await run(stable);
  await assert.rejects(run(beta),/frozen Beta maintenance must be inactive/);
  await local.exec("update cron.job set active=false where jobname='nicx-router-maintenance'");
  await run(beta);
  await assert.rejects(run(stable),/maintenance cron missing/);
  const d=(await local.query("insert into public.devices(owner_id,name) values($1,'fixture') returning id",[owner])).rows[0].id;
  await local.query("insert into private.device_credentials(device_id,token_hash) values($1,$2)",[d,'f'.repeat(64)]);
  await assert.rejects(run(beta),/frozen Beta contains live router credentials/);
  await local.exec('delete from private.device_credentials; grant execute on function public.set_notification_preference(uuid,uuid,boolean) to authenticated');
  await assert.rejects(run(beta),/service RPC privilege mismatch/);
 }finally{await local.close();}
});
