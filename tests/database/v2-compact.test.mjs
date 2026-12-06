import {test,before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {selectedV2,selectedSql} from './fixture-lineage.mjs';
import {PGlite} from '@electric-sql/pglite';
let db;
const uuid=()=>crypto.randomUUID();
const owner=uuid(),other=uuid(),device=uuid(),boot=uuid(),producer=uuid(),restart=uuid(),token='a'.repeat(64);
const q=async(sql,params=[]) => (await db.query(sql,params)).rows;
const registered=new Set();
const register=async(batch,credential=token)=>(await q('select monitor_v2.register_producer($1,$2,$3,$4,$5) result',[credential,batch.device_id,batch.boot_id,batch.producer_id,batch.sent_uptime_ms]))[0].result;
const ingest=async(batch,credential=token)=>{
 const key=batch.boot_id+':'+batch.producer_id;
 if(credential===token&&!registered.has(key)){
  await register(batch,credential);registered.add(key);
 }
 return (await q('select monitor_v2.ingest($1,$2::jsonb) result',[credential,JSON.stringify(batch)]))[0].result;
};
const envelope=(items,extra={})=>({schema_version:2,device_id:device,boot_id:boot,producer_id:producer,batch_id:uuid(),sent_uptime_ms:60000,items,...extra});
const item=(stream,seq,source_ms,extra={})=>({stream,seq,source_ms,interval_start_ms:null,policy_revision:1,observed_at:null,status:'valid',...extra});
const cpu=(seq=1,src=10000)=>item('cpu',seq,src,{interval_start_ms:src-10000,values:{cpu_pct:30,load1:0.1},detail:{cores:[20,40]}});
const traffic=(seq,start,end,rx='18446744073709551615',tx='0')=>item('traffic',seq,end,{interval_start_ms:start,values:{rx_bytes_delta:rx,tx_bytes_delta:tx}});
const clockEpoch=uuid();
const proof=(start=0,end=start)=>({start_epoch:clockEpoch,end_epoch:clockEpoch,start_sync_ms:start,end_sync_ms:end});
const claimFixture=async batch=>{
 await register(batch);registered.add(batch.boot_id+':'+batch.producer_id);
 const pk=(await q('select id from monitor_v2.producers where device_id=$1 and boot_id=$2 and producer_id=$3',[device,batch.boot_id,batch.producer_id]))[0].id;
 for(const i of batch.items.filter(i=>i.stream==='diagnostics'))await q("insert into monitor_v2.diagnostic_requests(device_id,id,kind,created_at,expires_at,producer_key,claimed_ms) values($1,$2,$3,now(),now()+interval '10 minutes',$4,0)",[device,i.detail.request_id,i.detail.kind,pk]);
};
const count=async table=>(await q('select count(*)::int n from monitor_v2.'+table))[0].n;
before(async()=>{
 db=new PGlite();
 await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
 await q('insert into auth.users values($1),($2)',[owner,other]);
 for(const file of selectedV2)await db.exec(selectedSql(file));
 await q("insert into monitor_v2.devices values($1,$2,'fixture')",[device,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[device,token]);
});
beforeEach(async()=>{await db.exec('reset role');await q('update monitor_v2.credentials set window_count=0,diagnostic_window_count=0,registration_count=0');await db.exec('set role service_role')});
after(async()=>{await db?.close()});
test('atomic mixed stream ingestion, accepted-only blocks, exact replay',async()=>{
 const batch=envelope([cpu(),item('wifi',1,30000,{detail:{stations:[]}}),item('memory',1,10000,{values:{mem_total_kb:444272,mem_available_kb:120000}}),traffic(1,0,10000)]);
 const ack=await ingest(batch);
 assert.deepEqual(ack.items.map(x=>x.status),['stored','stored','stored','stored']);
 assert.deepEqual(await ingest(batch),ack);
 assert.equal(await count('observations'),4);
 assert.equal(await count('observation_blocks'),1);
 const block=(await q('select items from monitor_v2.observation_blocks'))[0].items;
 assert.deepEqual(block,[cpu().detail,{stations:[]}]);
 assert.equal((await q('select rx_bytes_delta::text n from monitor_v2.observations where stream_id=3'))[0].n,'18446744073709551615');
 await assert.rejects(ingest({...batch,sent_uptime_ms:61000}),/changed batch replay/);
 const partial=await ingest(envelope([cpu(),item('wifi',2,60000,{detail:{stations:[]}})]));
 assert.deepEqual(partial.items.map(x=>x.status),['duplicate','stored']);
 assert.equal((await q('select items from monitor_v2.observation_blocks where id=(select id from monitor_v2.receipts where batch_id=$1)',[partial.batch_id]))[0].items.length,1);
});
test('same-boot producer restarts and delayed stream observations',async()=>{
 await ingest(envelope([traffic(1,0,10000)]));
 const reply=await ingest(envelope([cpu(),traffic(1,5000,15000),traffic(2,10000,20000),item('wifi',1,10000,{detail:{stations:[]}})],{producer_id:restart}));
 assert.deepEqual(reply.items.map(x=>x.status),['stored','rejected','stored','stored']);
 assert.equal(reply.items[1].reason,'traffic_overlap');
 assert.equal(await count('traffic_intervals'),1);
 // A delayed observation of a different family is not blocked by higher seq.
 const late=await ingest(envelope([item('wifi',0,5000,{detail:{stations:[]}})]));
 assert.equal(late.items[0].status,'stored');
});
test('changed item identity or malformed core row aborts all writes',async()=>{
 const before=[await count('receipts'),await count('observations'),await count('observation_blocks'),await count('traffic_intervals')];
 await assert.rejects(ingest(envelope([traffic(30,20000,30000),{...cpu(),values:{cpu_pct:60,load1:0.1}}])),/changed item replay/);
 await assert.rejects(ingest(envelope([traffic(31,20000,30000),item('memory',55,20000,{values:{mem_total_kb:10,mem_available_kb:20}})])),/check constraint/);
 assert.deepEqual([await count('receipts'),await count('observations'),await count('observation_blocks'),await count('traffic_intervals')],before);
});
test('invalid credentials and non-service roles cannot ingest',async()=>{
 await assert.rejects(ingest(envelope([]),'b'.repeat(64)),/invalid credential/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 await assert.rejects(ingest(envelope([])),/permission denied/);
 await assert.rejects(q('select fingerprint from monitor_v2.observations'),/permission denied/);
 assert.equal(await count('traffic_intervals'),1);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 assert.equal(await count('traffic_intervals'),0);
});
test('stale boot anchors reject new items',async()=>{
 await db.exec('reset role');
 await q("update monitor_v2.boot_anchors set estimated_boot_at=now()-interval '9 days' where device_id=$1 and boot_id=$2",[device,boot]);
 await db.exec('set role service_role');
 assert.equal((await ingest(envelope([cpu(50,20000)]))).items[0].reason,'admission_time');
});
test('rate limit applies to new requests, not exact replay',async()=>{
 const b=envelope([]);
 const ack=await ingest(b);
 for(let i=0;i<9;i++)await ingest(envelope([]));
 await assert.rejects(ingest(envelope([])),/rate limited/);
 assert.deepEqual(await ingest(b),ack);
});


test('bounded compact retention preserves receipts, blocks and traffic until eligible',async()=>{
 const b=uuid(),g=uuid();
 const batch=envelope([cpu(100,10000),item('wifi',100,20000,{detail:{stations:[]}}),traffic(100,0,10000)],{boot_id:b,producer_id:g});
 const ack=await ingest(batch);
 assert.deepEqual(ack.items.map(x=>x.status),['stored','stored','stored']);
 const rk=(await q('select id from monitor_v2.receipts where batch_id=$1',[batch.batch_id]))[0].id;
 const reclaim=async limit=>(await q('select monitor_v2.reclaim($1,$2) result',[device,limit]))[0].result;
 await db.exec('reset role');
 await q("update monitor_v2.receipts set received_at=now()-interval '4 days' where id=$1",[rk]);
 await db.exec('set role service_role');
 const first=await reclaim(1);
 assert.equal(first.observations,1);assert.equal(first.blocks,0);
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks where id=$1',[rk]))[0].n,1);
 for(let i=0;i<4;i++)await reclaim(1);
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks where id=$1',[rk]))[0].n,0);
 assert.deepEqual(await ingest(batch),ack);
 assert.equal((await q('select count(*)::int n from monitor_v2.traffic_intervals where boot_id=$1',[b]))[0].n,1);
 assert.equal((await ingest(envelope([cpu(100,20000)],{boot_id:b,producer_id:g}))).items[0].reason,'pruned_identity');
 await db.exec('reset role');
 await q("update monitor_v2.receipts set received_at=now()-interval '9 days' where id=$1",[rk]);
 await db.exec('set role service_role');await reclaim(1);
 assert.equal((await q('select count(*)::int n from monitor_v2.receipts where id=$1',[rk]))[0].n,0);
 assert.equal((await ingest(batch)).items[0].reason,'pruned_identity');
});
test('reclaim removes expired mixed-block detail without shifting retained offsets or receipts',async()=>{
 const b=uuid(),g=uuid();
 const log=item('logs',1,30000,{detail:{severity:5,service:'fixture',message:'retained log'}});
 const w=item('wifi',1,20000,{detail:{stations:[],fixture:'expired wifi detail'}});
 const mixed=envelope([cpu(),w,log],{boot_id:b,producer_id:g});
 const ack=await ingest(mixed);
 const rk=(await q('select id from monitor_v2.receipts where batch_id=$1',[mixed.batch_id]))[0].id;
 const pk=(await q('select id from monitor_v2.producers where boot_id=$1 and producer_id=$2',[b,g]))[0].id;
 const original=(await q('select items from monitor_v2.observation_blocks where id=$1',[rk]))[0].items;
 const survivor=original.find(x=>x.message===log.detail.message);
 const offset=original.indexOf(survivor);
 await db.exec('reset role');
 await q("update monitor_v2.receipts set received_at=now()-interval '4 days' where id=$1",[rk]);
 await db.exec('set role service_role');
 await q('select monitor_v2.reclaim($1,5000)',[device]);
 const rows=(await q('select items,first_effective_at,last_effective_at from monitor_v2.observation_blocks where id=$1',[rk]))[0];
 assert.deepEqual(rows.items,original.map((x,i)=>i===offset?survivor:null));
 assert.equal(rows.first_effective_at.getTime(),rows.last_effective_at.getTime());
 assert.deepEqual(await ingest(mixed),ack);
 assert.deepEqual((await q("select monitor_v2.observation_detail($1,$2,'logs',1) result",[device,pk]))[0].result,log.detail);
 assert.equal((await q("select monitor_v2.observation_detail($1,$2,'wifi',1) result",[device,pk]))[0].result,null);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.deepEqual((await q('select items from monitor_v2.observation_blocks where id=$1',[rk]))[0].items,rows.items);
 await assert.rejects(q('update monitor_v2.observation_blocks set items=$1 where id=$2',[JSON.stringify(original),rk]),/permission denied/);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 assert.equal((await q('select items from monitor_v2.observation_blocks where id=$1',[rk])).length,0);
 await db.exec('reset role');
 // Simulate an orphan awaiting bounded cleanup; the owner cannot read it.
 await q('delete from monitor_v2.observations where receipt_key=$1',[rk]);
 await db.exec("set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.equal((await q('select items from monitor_v2.observation_blocks where id=$1',[rk])).length,0);
 await db.exec('reset role;set role service_role');
 await q('select monitor_v2.reclaim($1,5000)',[device]);
 assert.equal((await q('select items from monitor_v2.observation_blocks where id=$1',[rk])).length,0);
});
test('compact ownership filters live details and restricts receipt internals',async()=>{
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.ok((await q('select count(seq)::int n from monitor_v2.observations'))[0].n>0);
 assert.ok(await count('observation_blocks')>0);
 await assert.rejects(q('select disposition from monitor_v2.receipts'),/permission denied/);
 await assert.rejects(q("update monitor_v2.observations set cpu_pct=99"),/permission denied/);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 assert.equal((await q('select count(seq)::int n from monitor_v2.observations'))[0].n,0);
 assert.equal(await count('observation_blocks'),0);
});

test('billing retains exact contained sums and separately reports boundary and clock uncertainty',async()=>{
 const b=uuid(),g=uuid(),date=new Date(Date.now()-3600000);
 const end=new Date(Math.floor(date.getTime()/900000)*900000);
 const observedAt=ms=>new Date(+end+ms).toISOString();
 const items=[
  {...traffic(1,0,10000,'100','0'),observed_at:observedAt(-2000),interval_start_at:observedAt(-12000),detail:{clock_proof:proof()}},
  {...traffic(2,10000,20000,'40','50'),observed_at:observedAt(8000),interval_start_at:observedAt(-2000),detail:{clock_proof:proof()}},
  {...traffic(3,20000,30000,'60',null),observed_at:observedAt(18000),interval_start_at:observedAt(8000),detail:{clock_proof:proof()}},
  traffic(4,30000,40000,'99',null),
 ];
 const batch=envelope(items,{boot_id:b,producer_id:g,sent_uptime_ms:Date.now()-(+end-12000)});
 const ack=await ingest(batch);
 assert.ok(ack.items.every(x=>x.status==='stored'));
 const summary=async(from,to)=>(await q('select monitor_v2.traffic_summary($1,$2,$3) result',[device,from,to]))[0].result;
 let s=await summary(new Date(+end-900000),new Date(+end));
 assert.equal(s.rx_bytes_exact,'100');assert.equal(s.tx_bytes_exact,'0');
 assert.equal(s.rx_possible_additional,'40');assert.equal(s.tx_possible_additional,'50');
 s=await summary(new Date(+end),new Date(+end+900000));
 assert.equal(s.rx_bytes_exact,'60');assert.equal(s.tx_bytes_exact,null);
 assert.equal(s.rx_possible_additional,'40');
 s=await summary(new Date(+end-900000),new Date(+end+900000));
 assert.equal(s.rx_bytes_exact,'200');assert.equal(s.tx_bytes_exact,'50');
 assert.ok(BigInt(s.unallocated_all_retained.rx_bytes)>=99n);
 const original=s;
 assert.deepEqual(await ingest(batch),ack);
 assert.deepEqual(await summary(new Date(+end-900000),new Date(+end+900000)),original);
 // Guard pruning does not remove the authoritative aggregate.
 await db.exec('reset role');
 await q("update monitor_v2.boot_anchors set estimated_boot_at=now()-interval '9 days' where boot_id=$1",[b]);
 await db.exec('set role service_role');
 const reclaim=async()=>(await q('select monitor_v2.reclaim($1,5000) result',[device]))[0].result;
 assert.ok((await reclaim()).traffic_guards>=1);
 assert.equal((await q('select count(*)::int n from monitor_v2.traffic_intervals where boot_id=$1',[b]))[0].n,0);
 assert.deepEqual(await summary(new Date(+end-900000),new Date(+end+900000)),original);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+other+"'");
 await assert.rejects(summary(new Date(+end-900000),new Date(+end+900000)),/device not owned/);
});

test('calendar tiers use UTC, ISO weeks and real month/year boundaries',async()=>{
 await db.exec("set time zone 'America/New_York'");
 const rows=await q("select date_trunc('week','2024-03-01T01:00:00Z'::timestamptz,'UTC')::text week, monitor_v2.tier_bucket_end('month','2024-02-01T00:00:00Z') as feb, monitor_v2.tier_bucket_end('year','2024-01-01T00:00:00Z') as year_end, monitor_v2.tier_bucket_end('day','2024-03-10T00:00:00Z') as dst_day");
 assert.equal(new Date(rows[0].week).toISOString(),'2024-02-26T00:00:00.000Z');
 assert.equal(new Date(rows[0].feb).toISOString(),'2024-03-01T00:00:00.000Z');
 assert.equal(new Date(rows[0].year_end).toISOString(),'2025-01-01T00:00:00.000Z');
 assert.equal(new Date(rows[0].dst_day).toISOString(),'2024-03-11T00:00:00.000Z');
 await db.exec("set time zone 'UTC'");
});
test('every tier receives late observations once, with weighted statistics and null counts',async()=>{
 const b=uuid(),g=uuid(),base=Math.floor((Date.now()-3600000)/3600000)*3600000;
 const iso=offset=>new Date(base+offset).toISOString();
 const batch=envelope([
 {...cpu(1,10000),observed_at:iso(10000),values:{cpu_pct:10,load1:1}},
 {...cpu(2,30000),observed_at:iso(30000),interval_start_ms:10000,values:{cpu_pct:40,load1:2}},
 item('cpu',3,40000,{observed_at:iso(40000),status:'unavailable',values:{cpu_pct:null,load1:null}}),
 ],{boot_id:b,producer_id:g});
 const before=await q("select resolution,bucket,sample_count,gauge_count,gauge_sum,cpu_duration_ms,cpu_weighted_sum from monitor_v2.metric_rollups where device_id=$1 and stream_id=1",[device]);
 const ack=await ingest(batch);
 assert.ok(ack.items.every(x=>x.status==='stored'));
 const after=await q("select resolution,bucket,sample_count,gauge_count,gauge_sum,cpu_duration_ms,cpu_weighted_sum from monitor_v2.metric_rollups where device_id=$1 and stream_id=1",[device]);
 for(const tier of ['hour','day','week','month','year']){
  const bucket=(await q("select date_trunc($1,$2::timestamptz,'UTC') b",[tier,iso(10000)]))[0].b;
  const find=rows=>rows.find(x=>x.resolution===tier&&+new Date(x.bucket)===+new Date(bucket));
  const a=find(after),old=find(before);
  assert.equal(a.sample_count-(old?.sample_count??0),3);
  assert.equal(a.gauge_count-(old?.gauge_count??0),2);
  assert.equal(a.gauge_sum-(old?.gauge_sum??0),50);
  assert.equal(Number(a.cpu_duration_ms)-Number(old?.cpu_duration_ms??0),30000);
  assert.equal(a.cpu_weighted_sum-(old?.cpu_weighted_sum??0),900000);
 }
 assert.deepEqual(await ingest(batch),ack);
 assert.deepEqual(await q("select resolution,bucket,sample_count,gauge_count,gauge_sum,cpu_duration_ms,cpu_weighted_sum from monitor_v2.metric_rollups where device_id=$1 and stream_id=1",[device]),after);
 const hour=async(since=null,epoch=null)=>(await q("select monitor_v2.rollup_history($1,'cpu','hour',$2,$3,$4,$5) result",[device,iso(0),iso(3600000),since,epoch]))[0].result;
 const first=await hour();assert.equal(first.rows.length,1);
 const late=envelope([{...cpu(4,20000),observed_at:iso(20000),values:{cpu_pct:100,load1:0}}],{boot_id:b,producer_id:g});
 await ingest(late);
 const delta=await hour(first.revision,first.retention_epoch);
 assert.equal(delta.rows.length,1);
 assert.equal(delta.rows[0].sample_count,first.rows[0].sample_count+1);
 assert.equal(delta.rows[0].max,100);
 assert.equal((await hour(delta.revision,delta.retention_epoch)).rows.length,0);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+other+"'");
 await assert.rejects(hour(),/device not owned/);
});
test('retention drops expired fine buckets and preserves coarser buckets',async()=>{
 // Populate synthetic historic summaries for every tier using the same
 // aggregate fields, without pretending to ingest beyond the 8-day horizon.
 await db.exec('reset role');
 await q("insert into monitor_v2.metric_rollups select device_id,stream_id,resolution,date_trunc(resolution,now()-interval '3 years','UTC'),commit_revision,sample_count,valid_status_count,gauge_min,gauge_max,gauge_sum,gauge_count,secondary_min,secondary_max,secondary_sum,secondary_count,cpu_duration_ms,cpu_weighted_sum,rx_sum,tx_sum,rx_count,tx_count,rx_interval_ms,tx_interval_ms from (select distinct on(resolution) * from monitor_v2.metric_rollups where device_id=$1 and stream_id=1 order by resolution,bucket desc) r",[device]);
 const before=await q("select resolution from monitor_v2.metric_rollups where device_id=$1 and bucket<now()-interval '2 years' order by resolution",[device]);
 assert.deepEqual(before.map(x=>x.resolution),['day','hour','month','week','year']);
 await db.exec('set role service_role');
 const result=(await q('select monitor_v2.reclaim($1,5000) result',[device]))[0].result;
 assert.ok(result.rollups>=3);
 const after=await q("select resolution from monitor_v2.metric_rollups where device_id=$1 and bucket<now()-interval '2 years' order by resolution",[device]);
 assert.deepEqual(after.map(x=>x.resolution),['month','year']);
});

test('custom billing day, month clamping, leap year and local timezone boundaries',async()=>{
 const bounds=async(ref,day,zone)=>(await q('select monitor_v2.billing_bounds($1,$2,$3) result',[ref,day,zone]))[0].result;
 let b=await bounds('2026-11-30T12:00:00Z',8,'Asia/Kolkata');
 assert.equal(b.start_date,'2026-11-08');assert.equal(b.end_date,'2026-12-08');
 assert.equal(new Date(b.start_at).toISOString(),'2026-11-07T18:30:00.000Z');
 assert.equal((await bounds('2026-12-07T18:29:59Z',8,'Asia/Kolkata')).start_date,'2026-11-08');
 assert.equal((await bounds('2026-12-07T18:30:00Z',8,'Asia/Kolkata')).start_date,'2026-12-08');
 b=await bounds('2024-03-01T12:00:00Z',31,'UTC');
 assert.equal(b.start_date,'2024-02-29');assert.equal(b.end_date,'2024-03-31');assert.equal(b.previous_start_date,'2024-01-31');
 b=await bounds('2025-02-28T12:00:00Z',31,'UTC');
 assert.equal(b.start_date,'2025-02-28');assert.equal(b.end_date,'2025-03-31');
 b=await bounds('2026-03-15T12:00:00Z',1,'America/New_York');
 assert.equal(new Date(b.start_at).toISOString(),'2026-03-01T05:00:00.000Z');
 assert.equal(new Date(b.end_at).toISOString(),'2026-04-01T04:00:00.000Z');
 await assert.rejects(bounds('2026-11-30T00:00:00Z',32,'UTC'),/invalid billing calendar/);
 await assert.rejects(bounds('2026-11-30T00:00:00Z',8,'Invalid/Timezone'),/invalid billing calendar/);
});
test('owner-scoped revisioned billing settings do not rewrite traffic or old policy',async()=>{
 const change=async(who,rev,day,zone)=>(await q('select monitor_v2.set_billing_policy($1,$2,$3,$4,$5) result',[who,device,rev,day,zone]))[0].result;
 const summary=async(rev=null)=>(await q("select monitor_v2.monthly_usage_summary($1,'billing_cycle',now(),$2) result",[device,rev]))[0].result;
 const original=await q("select coalesce(sum(rx_bytes),0)::text rx,coalesce(sum(tx_bytes),0)::text tx from monitor_v2.traffic_buckets where device_id=$1",[device]);
 assert.equal((await summary()).start_day,1);
 await assert.rejects(change(other,0,8,'Asia/Kolkata'),/device not owned/);
 assert.equal((await change(owner,0,8,'Asia/Kolkata')).revision,'1');
 assert.equal((await change(owner,1,8,'Asia/Kolkata')).revision,'1');
 await assert.rejects(change(owner,0,9,'UTC'),/revision conflict/);
 assert.equal((await summary()).start_day,8);
 assert.equal((await change(owner,1,15,'UTC')).revision,'2');
 assert.equal((await summary()).start_day,15);
 assert.equal((await summary(1)).start_day,8);
 assert.equal((await summary(0)).start_day,1);
 assert.deepEqual(await q("select coalesce(sum(rx_bytes),0)::text rx,coalesce(sum(tx_bytes),0)::text tx from monitor_v2.traffic_buckets where device_id=$1",[device]),original);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.equal((await summary()).start_day,15);
 await assert.rejects(change(owner,2,8,'UTC'),/permission denied/);
 await assert.rejects(q("insert into monitor_v2.billing_policies values($1,99,8,'UTC',now())",[device]),/permission denied/);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 await assert.rejects(summary(),/device not owned/);
 assert.equal((await q('select count(*)::int n from monitor_v2.billing_policies'))[0].n,0);
});

test('monthly and billing-cycle views share one ledger, independent of selection',async()=>{
 const separate=uuid();
 await q("insert into monitor_v2.devices values($1,$2,'monthly fixture')",[separate,owner]);
 // Explicit policy revision so fixed reference dates remain deterministic.
 await q("insert into monitor_v2.billing_policies values($1,1,8,'Asia/Kolkata','2026-10-01T00:00:00Z')",[separate]);
 const entries=[
  ['2026-10-31T19:00:00Z','100','10'], // Nov 1 local
  ['2026-11-07T18:15:00Z','200','20'], // Nov 7 local
  ['2026-11-07T18:30:00Z','300','30'], // Nov 8 local
  ['2026-11-30T18:15:00Z','400','40'], // Nov 30 local
  ['2026-11-30T18:30:00Z','500','50'], // Dec 1 local
  ['2026-12-07T18:15:00Z','600','60'], // Dec 7 local
  ['2026-12-07T18:30:00Z','700','70'], // Dec 8 local
 ];
 for(const [at,rx,tx] of entries)await q(
  "insert into monitor_v2.traffic_bucket_sets(device_id,bucket,combined) values($1,$2,row($3::numeric,$4::numeric,1,1,10000::bigint,10000::bigint,'{}'::int4multirange,'{}'::int4multirange,false,false)::monitor_v2.bucket_value)",
  [separate,at,rx,tx]);
 const summary=async(mode,ref='2026-11-30T12:00:00Z',rev=null)=>(await q(
  'select monitor_v2.monthly_usage_summary($1,$2,$3,$4) result',[separate,mode,ref,rev]))[0].result;
 const calendar=await summary('calendar_month');
 const billing=await summary('billing_cycle');
 assert.deepEqual([calendar.mode,calendar.start_day,calendar.billing_start_day,calendar.start_date,calendar.end_date],
  ['calendar_month',1,8,'2026-11-01','2026-12-01']);
 assert.deepEqual([billing.mode,billing.start_day,billing.billing_start_day,billing.start_date,billing.end_date],
  ['billing_cycle',8,8,'2026-11-08','2026-12-08']);
 assert.equal(calendar.current.rx_bytes_exact,'1000');
 assert.equal(calendar.current.tx_bytes_exact,'100');
 assert.equal(billing.current.rx_bytes_exact,'1800');
 assert.equal(billing.current.tx_bytes_exact,'180');
 assert.equal(billing.previous.rx_bytes_exact,'300');
 assert.equal((await summary('billing_cycle','2026-12-07T18:30:00Z')).current.rx_bytes_exact,'700');
 assert.equal((await summary('calendar_month')).policy_revision,'1');
 assert.equal((await summary('calendar_month')).billing_start_day,8);
 assert.equal((await q("select count(*)::int n from monitor_v2.traffic_buckets where device_id=$1",[separate]))[0].n,7);
 await assert.rejects(summary('invalid'),/invalid monthly usage mode/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.equal((await summary('calendar_month')).current.rx_bytes_exact,'1000');
 assert.equal((await summary('billing_cycle')).current.rx_bytes_exact,'1800');
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 await assert.rejects(summary('calendar_month'),/device not owned/);
 await assert.rejects(summary('billing_cycle'),/device not owned/);
 await db.exec('reset role;set role anon');
 await assert.rejects(summary('calendar_month'),/permission denied/);
});

test('registered retired boots and same-boot generations cannot replace active live data',async()=>{
 const oldBoot=uuid(),oldProducer=uuid(),newBoot=uuid(),newProducer=uuid();
 const b1=envelope([cpu(1,10000)],{boot_id:oldBoot,producer_id:oldProducer});
 await ingest(b1);
 const b2=envelope([cpu(1,10000)],{boot_id:newBoot,producer_id:newProducer});
 await ingest(b2);
 const live=async()=>(await q('select * from monitor_v2.device_live where device_id=$1',[device]))[0];
 const current=await live();
 const late=envelope([{...cpu(2,20000),values:{cpu_pct:99,load1:9}}],{boot_id:oldBoot,producer_id:oldProducer});
 await ingest(late);
 const after=await live();
 assert.equal(after.active_producer_key,current.active_producer_key);
 assert.deepEqual(after.summary,current.summary);
 assert.deepEqual(after.last_active_receipt_at,current.last_active_receipt_at);
 assert.ok(BigInt(after.commit_revision)>BigInt(current.commit_revision));
 assert.equal((await register(b1)).active,false);
 await assert.rejects(register({...b1,producer_id:uuid()}),/retired boot/);
 const restarted=envelope([{...cpu(1,30000),values:{cpu_pct:55,load1:1}}],{boot_id:newBoot,producer_id:uuid()});
 await ingest(restarted);
 assert.equal((await live()).summary.cpu.values.cpu_pct,55);
 await ingest(envelope([cpu(2,40000)],{boot_id:newBoot,producer_id:newProducer}));
 assert.equal((await live()).summary.cpu.values.cpu_pct,55);
});
test('raw history freezes pages, includes late data through revision delta and resets after expiry',async()=>{
 const b=uuid(),g=uuid(),t=Date.now()-30000;
 const point=(n,offset)=>({...cpu(n,10000+n*1000),observed_at:new Date(t+offset).toISOString()});
 const initial=envelope([point(1,0),point(2,2000),point(3,4000)],{boot_id:b,producer_id:g});
 await ingest(initial);
 const from=new Date(t-1),to=new Date(t+5000);
 const history=async({limit=2,since=null,snapshot=null,epoch=null,cursor=null}={})=>(await q(
 'select monitor_v2.raw_history($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) result',
 [device,'cpu',from,to,limit,since,snapshot,epoch,cursor?.at??null,cursor?.producer??null,cursor?.seq??null]))[0].result;
 const first=await history();
 assert.equal(first.has_more,true);
 assert.deepEqual(first.rows.map(x=>x.seq),[1,2]);
 await ingest(envelope([point(4,1000)],{boot_id:b,producer_id:g}));
 const next=await history({snapshot:first.revision,epoch:first.retention_epoch,cursor:first.cursor});
 assert.equal(next.has_more,false);assert.deepEqual(next.rows.map(x=>x.seq),[3]);
 const delta=await history({since:first.revision,epoch:first.retention_epoch});
 assert.deepEqual(delta.rows.map(x=>x.seq),[4]);
 await assert.rejects(history({since:first.revision}),/invalid history request/);
 await assert.rejects(history({snapshot:first.revision}),/invalid history request/);
 const detail=async()=>(await q("select monitor_v2.observation_detail($1,$2,'cpu',1) result",[device,first.rows[0].producer_key]))[0].result;
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.deepEqual(await detail(),{cores:[20,40]});
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 assert.equal(await detail(),null);
 await assert.rejects(history(),/device not owned/);
 await db.exec('reset role');
 await q("update monitor_v2.receipts set received_at=now()-interval '4 days' where batch_id=$1",[initial.batch_id]);
 await db.exec('set role service_role');
 await q('select monitor_v2.reclaim($1,5000)',[device]);
 assert.equal((await history({snapshot:first.revision,epoch:first.retention_epoch,cursor:first.cursor})).reset_required,true);
});

test('structural heartbeats share immutable boot-scoped versions; logs stay out of live state',async()=>{
 const b=uuid(),g=uuid();
 const structural=(seq,payload)=>item('structural',seq,10000+seq,{detail:{kind:'package_dependencies',payload}});
 const log=item('logs',1,20000,{detail:{severity:5,service:'kernel',message:'fixture message'}});
 const critical=item('critical',1,21000,{detail:{severity:2,service:'kernel',message:'fixture critical'}});
 const diagnostic=item('diagnostics',1,22000,{detail:{kind:'ppe',request_id:uuid(),snapshot:{supported:false}}});
 const first=envelope([structural(1,{packages:['fixture']}),log,critical,diagnostic],{boot_id:b,producer_id:g});
 await claimFixture(first);
 const ack=await ingest(first);
 assert.ok(ack.items.every(x=>x.status==='stored'));
 const next=envelope([structural(2,{packages:['fixture']}),structural(3,{packages:['changed']})],{boot_id:b,producer_id:g});
 await ingest(next);
 assert.equal((await q('select count(id)::int n from monitor_v2.structural_versions where boot_id=$1',[b]))[0].n,2);
 const key=(await q('select id from monitor_v2.producers where boot_id=$1',[b]))[0].id;
 const refs=await q('select seq,structural_id,detail_offset from monitor_v2.observations where producer_key=$1 and stream_id=18 order by seq',[key]);
 assert.equal(refs[0].structural_id,refs[1].structural_id);
 assert.notEqual(refs[1].structural_id,refs[2].structural_id);
 assert.ok(refs.every(r=>r.detail_offset===null));
 assert.equal((await q('select summary from monitor_v2.device_live where device_id=$1',[device]))[0].summary.logs,undefined);
 const detail=async seq=>(await q("select monitor_v2.observation_detail($1,$2,'structural',$3) result",[device,key,seq]))[0].result;
 assert.deepEqual(await detail(1),{kind:'package_dependencies',payload:{packages:['fixture']}});
 assert.deepEqual(await ingest(first),ack);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+other+"'");
 assert.equal(await detail(1),null);
 await db.exec('reset role');
 await q("update monitor_v2.receipts set received_at=now()-interval '4 days' where batch_id in ($1,$2)",[first.batch_id,next.batch_id]);
 await db.exec('set role service_role');
 await q('select monitor_v2.reclaim($1,5000)',[device]);
 assert.equal((await q('select count(seq)::int n from monitor_v2.observations where producer_key=$1',[key]))[0].n,3);
 assert.equal((await q('select count(id)::int n from monitor_v2.structural_versions where boot_id=$1',[b]))[0].n,1);
 assert.deepEqual((await q('select monitor_v2.current_structure($1) result',[device]))[0].result.package_dependencies.payload,{packages:['changed']});
 await db.exec('reset role');
 await q("update monitor_v2.receipts set received_at=now()-interval '8 days' where batch_id=$1",[first.batch_id]);
 await db.exec('set role service_role');
 await q('select monitor_v2.reclaim($1,5000)',[device]);
 assert.equal((await q('select count(seq)::int n from monitor_v2.observations where producer_key=$1',[key]))[0].n,0);
});

test('daily expanded-byte quota is atomic, exact retries free and UTC rollover resets allowance',async()=>{
 await db.exec('reset role');
 await q("update monitor_v2.credentials set admitted_bytes=0,byte_day=(now() at time zone 'UTC')::date where device_id=$1",[device]);
 await db.exec('set role service_role');
 const b=envelope([]);
 const ack=await ingest(b);
 const bytes=(await q('select admitted_bytes from monitor_v2.credentials where device_id=$1',[device]))[0].admitted_bytes;
 assert.ok(Number(bytes)>0);
 assert.deepEqual(await ingest(b),ack);
 assert.equal((await q('select admitted_bytes from monitor_v2.credentials where device_id=$1',[device]))[0].admitted_bytes,bytes);
 await db.exec('reset role');
 await q('update monitor_v2.credentials set admitted_bytes=100663296 where device_id=$1',[device]);
 await db.exec('set role service_role');
 await assert.rejects(ingest(envelope([])),/daily ingress byte quota/);
 assert.deepEqual(await ingest(b),ack);
 await db.exec('reset role');
 await q("update monitor_v2.credentials set byte_day=(now() at time zone 'UTC')::date-1 where device_id=$1",[device]);
 await db.exec('set role service_role');
 await ingest(envelope([]));
 assert.ok(Number((await q('select admitted_bytes from monitor_v2.credentials where device_id=$1',[device]))[0].admitted_bytes)<1000);
});

test('structural latest survives expiry, ignores delayed older state, clears on new boot and isolates owners',async()=>{
 const b=uuid(),g=uuid();
 const structural=(seq,src,zone)=>item('structural',seq,src,{detail:{kind:'timezone',payload:{zone}}});
 const first=envelope([structural(1,20000,'Asia/Kolkata')],{boot_id:b,producer_id:g});
 const firstReceipt=await ingest(first);
 const revision=async()=>String((await q('select structure_revision from monitor_v2.device_live where device_id=$1',[device]))[0].structure_revision);
 const initial=BigInt(await revision());
 await ingest(envelope([cpu(10,25000)],{boot_id:b,producer_id:g}));
 assert.equal(BigInt(await revision()),initial);
 assert.deepEqual(await ingest(first),firstReceipt);
 assert.equal(BigInt(await revision()),initial);
 await ingest(envelope([structural(2,10000,'UTC')],{boot_id:b,producer_id:g}));
 const current=async()=>(await q('select monitor_v2.current_structure($1) result',[device]))[0].result;
 assert.equal((await current()).timezone.payload.zone,'Asia/Kolkata');
 assert.equal(BigInt(await revision()),initial);
 await db.exec('reset role');
 await q("update monitor_v2.receipts set received_at=now()-interval '4 days' where producer_key=(select id from monitor_v2.producers where boot_id=$1 and producer_id=$2)",[b,g]);
 await db.exec('set role service_role');
 await q('select monitor_v2.reclaim($1,5000)',[device]);
 assert.equal((await current()).timezone.payload.zone,'Asia/Kolkata');
 assert.equal(BigInt(await revision()),initial);
 assert.equal((await q('select count(id)::int n from monitor_v2.structural_versions where boot_id=$1',[b]))[0].n,1);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.equal((await current()).timezone.payload.zone,'Asia/Kolkata');
 await assert.rejects(q('delete from monitor_v2.structural_latest'),/permission denied/);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 assert.deepEqual(await current(),{});
 assert.equal((await q('select structure_revision from monitor_v2.device_live where device_id=$1',[device])).length,0);
 await db.exec('reset role;set role service_role');
 const restart=envelope([structural(1,30000,'UTC')],{boot_id:b,producer_id:uuid()});
 await register(restart);registered.add(restart.boot_id+':'+restart.producer_id);
 assert.equal(BigInt(await revision()),initial);
 await ingest(restart);
 assert.equal((await current()).timezone.payload.zone,'UTC');
 assert.equal(BigInt(await revision()),initial+1n);
 await ingest(envelope([structural(3,40000,'Asia/Kolkata')],{boot_id:b,producer_id:g}));
 assert.equal((await current()).timezone.payload.zone,'UTC');
 assert.equal(BigInt(await revision()),initial+1n);
 const reboot=envelope([],{boot_id:uuid(),producer_id:uuid()});
 await ingest(reboot);
 assert.deepEqual(await current(),{});
 assert.equal(BigInt(await revision()),initial+2n);
});
test('bounded diagnostic count cap preserves newest records and exact receipts',async()=>{
 const b=uuid(),g=uuid();
 const diag=n=>item('diagnostics',n,10000+n,{detail:{kind:'ppe',request_id:uuid(),snapshot:{fixture:n}}});
 const first=envelope([diag(1),diag(2)],{boot_id:b,producer_id:g});
 await claimFixture(first);
 const ack=await ingest(first);
 for(let n=3;n<=55;n+=2){
  await db.exec('reset role');
  await q('update monitor_v2.credentials set window_count=0 where device_id=$1',[device]);
  await db.exec('set role service_role');
  const batch=envelope([diag(n),...(n<55?[diag(n+1)]:[])],{boot_id:b,producer_id:g});await claimFixture(batch);await ingest(batch);
 }
 const key=(await q('select id from monitor_v2.producers where boot_id=$1',[b]))[0].id;
 const rows=async()=>(await q('select seq from monitor_v2.observations where producer_key=$1 and stream_id=21 order by seq',[key])).map(r=>Number(r.seq));
 assert.equal((await rows()).length,55);
 await q('select monitor_v2.reclaim($1,2)',[device]);
 assert.deepEqual(await rows(),Array.from({length:53},(_,i)=>i+3));
 await q('select monitor_v2.reclaim($1,5000)',[device]);
 assert.deepEqual(await rows(),Array.from({length:50},(_,i)=>i+6));
 const retained=(await q('select b.items,o.detail_offset from monitor_v2.observations o join monitor_v2.observation_blocks b on b.id=o.receipt_key and o.detail_offset is not null where o.producer_key=$1 and o.stream_id=21 and o.seq=6',[key]))[0];
 assert.equal(retained.items[0],null);
 assert.equal(retained.items[retained.detail_offset].snapshot.fixture,6);
 assert.deepEqual(await ingest(first),ack);
 const rebatch=await ingest(envelope([first.items[0]],{boot_id:b,producer_id:g}));
 assert.equal(rebatch.items[0].reason,'pruned_identity');
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks b join monitor_v2.receipts r using(id) where r.batch_id=$1',[first.batch_id]))[0].n,0);
 // Event history allows seven days, unlike ordinary observations.
 const history=(await q("select monitor_v2.raw_history($1,'diagnostics',now()-interval '7 days',now()) result",[device]))[0].result;
 assert.ok(history.rows.length>=50);
 await assert.rejects(q("select monitor_v2.raw_history($1,'cpu',now()-interval '7 days',now())",[device]),/invalid history request/);
});

test('event caps preserve separate normal and critical quotas',async()=>{
 const b=uuid(),g=uuid();
 const log=(stream,seq)=>item(stream,seq,10000+seq,{detail:{severity:stream==='critical'?2:5,service:'fixture',message:'bounded'}});
 const initial=envelope([log('logs',1),log('critical',1)],{boot_id:b,producer_id:g});
 await ingest(initial);
 const key=(await q('select id from monitor_v2.producers where boot_id=$1',[b]))[0].id;
 // Populate maintenance-only rows sharing the fixture detail offsets, so
 // this exercises actual indexes/constraints without thousands of RPCs.
 await db.exec('reset role');
 await q(`insert into monitor_v2.observations(producer_key,stream_id,seq,source_ms,policy_revision,effective_at,clock_quality,status,receipt_key,detail_offset,fingerprint)
 select o.producer_key,o.stream_id,n,o.source_ms,o.policy_revision,o.effective_at,o.clock_quality,o.status,o.receipt_key,o.detail_offset,o.fingerprint
 from monitor_v2.observations o cross join lateral generate_series(2,case o.stream_id when 19 then 8002 else 2002 end) n
 where o.producer_key=$1 and o.stream_id in (19,20)`,[key]);
 await db.exec('set role service_role');
 const sizes=async()=>(await q('select stream_id,count(*)::int n,min(seq)::int first from monitor_v2.observations where producer_key=$1 and stream_id in (19,20) group by stream_id order by stream_id',[key]));
 await q('select monitor_v2.reclaim($1,5000)',[device]);
 // Existing test observations can also consume the global per-device cap.
 const counts=await q('select o.stream_id,count(*)::int n from monitor_v2.observations o join monitor_v2.producers p on p.id=o.producer_key where p.device_id=$1 and o.stream_id in (19,20) group by o.stream_id order by o.stream_id',[device]);
 assert.deepEqual(counts.map(r=>r.n),[8000,2000]);
 assert.ok((await sizes()).every(r=>r.first>=3));
 assert.ok((await q('select count(*)::int n from monitor_v2.observation_blocks b join monitor_v2.receipts r using(id) where r.batch_id=$1',[initial.batch_id]))[0].n===1);
});

test('traffic coverage merges adjacent ranges across producers but never invents missing intervals',async()=>{
 const b=uuid(),g=uuid();
 const make=items=>envelope(items,{boot_id:b,producer_id:g});
 const range=async()=>(await q('select start_ms,end_ms from monitor_v2.traffic_intervals where device_id=$1 and boot_id=$2 order by start_ms',[device,b])).map(r=>[Number(r.start_ms),Number(r.end_ms)]);
 const before=(await q('select coalesce(sum(rx_bytes),0)::text n from monitor_v2.traffic_unallocated where device_id=$1',[device]))[0].n;
 await ingest(make([traffic(1,0,10000,'10','0'),traffic(2,20000,30000,'30','0')]));
 assert.deepEqual(await range(),[[0,10000],[20000,30000]]);
 const bridge=make([traffic(3,10000,20000,'20','0')]);
 const ack=await ingest(bridge);
 assert.equal(ack.items[0].status,'stored');
 assert.deepEqual(await range(),[[0,30000]]);
 assert.deepEqual(await ingest(bridge),ack);
 assert.equal((await ingest(make([traffic(4,15000,25000,'999','0')]))).items[0].reason,'traffic_overlap');
 // Right-only merge, then a new gap. Another producer extends that range.
 await ingest(make([traffic(5,40000,50000,'50','0'),traffic(6,35000,40000,'5','0')]));
 assert.deepEqual(await range(),[[0,30000],[35000,50000]]);
 await ingest(envelope([traffic(1,50000,60000,'60','0')],{boot_id:b,producer_id:uuid()}));
 assert.deepEqual(await range(),[[0,30000],[35000,60000]]);
 const after=(await q('select coalesce(sum(rx_bytes),0)::text n from monitor_v2.traffic_unallocated where device_id=$1',[device]))[0].n;
 assert.equal(BigInt(after)-BigInt(before),175n);
});

test('coalesced coverage matches an independent interval model under out-of-order arrivals',async()=>{
 const b=uuid(),g=uuid();
 const accepted=[];
 let seed=17;
 const random=n=>{seed=(seed*48271)%2147483647;return seed%n;};
 const make=items=>envelope(items,{boot_id:b,producer_id:g});
 const before=BigInt((await q('select coalesce(sum(rx_bytes),0)::text n from monitor_v2.traffic_unallocated where device_id=$1',[device]))[0].n);
 let total=0n;
 for(let batch=0;batch<8;batch++){
  const items=Array.from({length:10},(_,i)=>{
   const start=random(55)*1000,end=start+(random(5)+1)*1000;
   return traffic(batch*10+i+1,start,end,String(batch*10+i+1),'0');
  });
  const expected=items.map(x=>{
   if(accepted.some(([a,z])=>a<x.source_ms&&z>x.interval_start_ms))return 'rejected';
   accepted.push([x.interval_start_ms,x.source_ms]);
   total+=BigInt(x.values.rx_bytes_delta);return 'stored';
  });
  const result=await ingest(make(items));
  assert.deepEqual(result.items.map(i=>i.status),expected);
 }
 const merged=[];
 for(const r of accepted.sort((a,b)=>a[0]-b[0])){
  if(merged.length&&merged.at(-1)[1]===r[0])merged.at(-1)[1]=r[1];else merged.push([...r]);
 }
 const actual=(await q('select start_ms,end_ms from monitor_v2.traffic_intervals where device_id=$1 and boot_id=$2 order by start_ms',[device,b])).map(r=>[Number(r.start_ms),Number(r.end_ms)]);
 assert.deepEqual(actual,merged);
 const after=BigInt((await q('select coalesce(sum(rx_bytes),0)::text n from monitor_v2.traffic_unallocated where device_id=$1',[device]))[0].n);
 assert.equal(after-before,total);
});

test('ordinary quota shedding preserves WAN reserve and exact mixed receipts',async()=>{
 const b=uuid(),g=uuid();
 const make=items=>envelope(items,{boot_id:b,producer_id:g});
 await db.exec('reset role');
 await q('update monitor_v2.credentials set ordinary_bytes=67108864,accounting_bytes=0,control_bytes=0,admitted_bytes=67108864 where device_id=$1',[device]);
 await db.exec('set role service_role');
 const only=make([item('wifi',1,10000,{detail:{stations:[]}})]);
 const denied=await ingest(only);
 assert.equal(denied.items[0].reason,'capacity_priority');
 const usage=async()=>(await q('select admitted_bytes,ordinary_bytes,accounting_bytes,control_bytes from monitor_v2.credentials where device_id=$1',[device]))[0];
 let charged=await usage();
 assert.equal(Number(charged.accounting_bytes),0);
 assert.ok(Number(charged.control_bytes)>0);
 const mixed=make([traffic(1,0,10000,'123','0'),cpu(1)]);
 const ack=await ingest(mixed);
 assert.deepEqual(ack.items.map(i=>[i.status,i.reason??null]),[['stored',null],['rejected','capacity_priority']]);
 charged=await usage();
 assert.ok(Number(charged.accounting_bytes)>0);
 assert.equal(Number(charged.ordinary_bytes),67108864);
 assert.deepEqual(await ingest(mixed),ack);
 assert.deepEqual(await usage(),charged);
 await db.exec('reset role');
 await q("update monitor_v2.credentials set control_bytes=8388608,admitted_bytes=ordinary_bytes+accounting_bytes+8388608 where device_id=$1",[device]);
 await db.exec('set role service_role');
 await assert.rejects(ingest(make([item('wifi',2,20000,{detail:{stations:[]}})])),/daily ingress byte quota/);
 const next=await ingest(make([traffic(2,10000,20000,'456','0')]));
 assert.equal(next.items[0].status,'stored');
 // Restore budget for independent later fixtures.
 await db.exec('reset role');
 await q('update monitor_v2.credentials set ordinary_bytes=0,accounting_bytes=0,control_bytes=0,admitted_bytes=0 where device_id=$1',[device]);
 await db.exec('set role service_role');
});
test('physical allocation soft limit sheds ordinary items, hard limit preserves replay and rejects new writes',async()=>{
 const b=uuid(),g=uuid(),make=items=>envelope(items,{boot_id:b,producer_id:g});
 await q('update monitor_v2.storage_health set allocated_bytes=167772160');
 const batch=make([traffic(1,0,10000,'123','0'),cpu(1)]);
 const ack=await ingest(batch);
 assert.deepEqual(ack.items.map(i=>i.status),['stored','rejected']);
 assert.equal(ack.items[1].reason,'capacity_priority');
 const before=await count('receipts');
 await q('update monitor_v2.storage_health set allocated_bytes=335544320');
 await assert.rejects(ingest(make([traffic(2,10000,20000,'456','0')])),/storage budget hard limit/);
 assert.deepEqual(await ingest(batch),ack);
 assert.equal(await count('receipts'),before);
 await q('update monitor_v2.storage_health set allocated_bytes=0');
});
test('maintenance measures allocation, rotates devices and rejects unprivileged callers',async()=>{
 const second=uuid();
 await q("insert into monitor_v2.devices values($1,$2,'maintenance second')",[second,other]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[second,'c'.repeat(64)]);
 const run=async()=>(await q('select monitor_v2.maintenance() result'))[0].result;
 const first=await run(),next=await run(),third=await run();
 assert.equal(first.busy,false);assert.equal(next.busy,false);
 assert.notEqual(first.device_id,next.device_id);
 assert.equal(first.device_id,third.device_id);
 assert.equal((await q('select allocated_bytes::text n from monitor_v2.storage_health'))[0].n,third.allocated_bytes);
 assert.ok(BigInt(third.allocated_bytes)>0n);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 await assert.rejects(run(),/permission denied/);
 await assert.rejects(q('select * from monitor_v2.storage_health'),/permission denied/);
});

test('stale physical measurement defers ordinary records until maintenance refresh',async()=>{
 const b=uuid(),g=uuid(),make=items=>envelope(items,{boot_id:b,producer_id:g});
 await register(make([]));registered.add(b+':'+g);
 await q("update monitor_v2.storage_health set allocated_bytes=0,measured_at=now()-interval '16 minutes'");
 const first=await ingest(make([traffic(1,0,10000,'7','0'),cpu(1)]));
 assert.deepEqual(first.items.map(i=>i.status),['stored','rejected']);
 await q('select monitor_v2.maintenance()');
 const second=await ingest(make([cpu(2,20000)]));
 assert.equal(second.items[0].status,'stored');
});

test('owner diagnostic request is idempotent, claimed by active producer and completes exactly once',async()=>{
 const b=uuid(),g=uuid(),id=uuid();
 const make=items=>envelope(items,{boot_id:b,producer_id:g});
 const hello=make([]);await register(hello);registered.add(b+':'+g);
 // Older test fixtures deliberately bypass owner admission. Age those
 // requests for this independent lifecycle test.
 await q("update monitor_v2.diagnostic_requests set created_at=now()-interval '2 days',expires_at=now()-interval '1 day' where device_id=$1",[device]);
 const request=async(who=owner,req=id,kind='ppe')=>(await q('select monitor_v2.request_diagnostic($1,$2,$3,$4) result',[who,device,req,kind]))[0].result;
 const poll=async(credential=token,producerId=g)=>(await q('select monitor_v2.poll_diagnostic($1,$2,$3,$4,$5) result',[credential,device,b,producerId,20000]))[0].result;
 await assert.rejects(request(other),/device not owned/);
 const hint=async(credential=token)=>(await q('select monitor_v2.ingest_with_diagnostic_hint($1,$2::jsonb) result',[credential,JSON.stringify(hello)]))[0].result;
 const firstHint=await hint();assert.equal(firstHint.diagnostic_pending,false);
 await assert.rejects(hint('b'.repeat(64)),/invalid credential/);
 const job=await request();assert.deepEqual(await request(),job);
 assert.deepEqual(await hint(),{receipt:firstHint.receipt,diagnostic_pending:true});
 assert.equal((await q('select producer_key from monitor_v2.diagnostic_requests where device_id=$1 and id=$2',[device,id]))[0].producer_key,null);
 await assert.rejects(request(owner,id,'edma'),/changed diagnostic request/);
 await assert.rejects(request(owner,uuid()),/diagnostic request quota/);
 await assert.rejects(poll('b'.repeat(64)),/invalid credential/);
 assert.deepEqual(await poll(),{request:job});
 const diag=(seq,source=30000,kind='ppe',request_id=id)=>item('diagnostics',seq,source,{detail:{kind,request_id,snapshot:{supported:false}}});
 const bad=await ingest(make([diag(1,10000),diag(2,30000,'edma'),diag(3,30000,'ppe',uuid())]));
 assert.ok(bad.items.every(i=>i.reason==='diagnostic_request'));
 const result=make([diag(4)]);
 const ack=await ingest(result);assert.equal(ack.items[0].status,'stored');
 assert.deepEqual(await ingest(result),ack);
 assert.equal((await ingest(make([diag(4)]))).items[0].status,'duplicate');
 assert.deepEqual(await poll(),{request:null});
 assert.deepEqual(await hint(),firstHint);
 assert.equal((await ingest(make([diag(5)]))).items[0].reason,'diagnostic_request');
 const status=async()=>(await q('select monitor_v2.diagnostic_status($1) result',[device]))[0].result;
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 const row=(await status()).find(x=>x.id===id);
 assert.equal(row.status,'completed');assert.equal(Number(row.result_seq),4);
 assert.deepEqual((await q('select monitor_v2.diagnostic_result($1,$2) result',[device,id]))[0].result.snapshot,{supported:false});
 await assert.rejects(request(),/permission denied/);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 assert.deepEqual(await status(),[]);
 assert.equal((await q('select monitor_v2.diagnostic_result($1,$2) result',[device,id]))[0].result,null);
});
test('diagnostics reject retired claims and expired jobs; active generation may reclaim',async()=>{
 const b=uuid(),g=uuid(),next=uuid(),id=uuid();
 const make=(items,producer_id=g)=>envelope(items,{boot_id:b,producer_id});
 await register(make([]));registered.add(b+':'+g);
 await q('select monitor_v2.request_diagnostic($1,$2,$3,$4)',[owner,device,id,'system']);
 const poll=async producerId=>(await q('select monitor_v2.poll_diagnostic($1,$2,$3,$4,$5) result',[token,device,b,producerId,20000]))[0].result;
 await poll(g);
 await register(make([],next));registered.add(b+':'+next);
 await assert.rejects(poll(g),/producer not active/);
 const diag=(seq)=>item('diagnostics',seq,30000,{detail:{kind:'system',request_id:id,snapshot:{fixture:true}}});
 assert.equal((await ingest(make([diag(1)]))).items[0].reason,'diagnostic_request');
 assert.equal((await poll(next)).request.id,id);
 await q("update monitor_v2.diagnostic_requests set created_at=now()-interval '20 minutes',expires_at=now()-interval '1 minute' where device_id=$1 and id=$2",[device,id]);
 assert.equal((await ingest(make([diag(1)],next))).items[0].reason,'diagnostic_request');
 assert.deepEqual(await poll(next),{request:null});
 const status=(await q('select monitor_v2.diagnostic_status($1) result',[device]))[0].result;
 assert.equal(status.find(x=>x.id===id).status,'expired');
});

test('V2 enrollment is one-use, owner-bound, expiring and rotates credentials atomically',async()=>{
 const id=uuid(),code='d'.repeat(64),key='e'.repeat(64),replacement='f'.repeat(64);
 await q("select monitor_v2.issue_enrollment($1,$2,'V2 enrollment fixture')",[owner,code]);
 const result=(await q('select monitor_v2.enroll_device($1,$2,$3) result',[code,key,id]))[0].result;
 assert.equal(result.device_id,id);
 assert.deepEqual((await q('select monitor_v2.enroll_device($1,$2,$3) result',[code,key,id]))[0].result,result);
 await assert.rejects(q('select monitor_v2.enroll_device($1,$2,$3)',[code,'1'.repeat(64),id]),/invalid credential/);
 await assert.rejects(q('select monitor_v2.enroll_device($1,$2,$3)',[code,key,uuid()]),/invalid credential/);
 assert.equal((await q('select owner_id from monitor_v2.devices where id=$1',[id]))[0].owner_id,owner);
 await assert.rejects(q('select monitor_v2.change_credential($1,$2,$3)',[other,id,replacement]),/device not owned/);
 await q('select monitor_v2.check_credential($1,$2)',[key,id]);
 const status=async who=>(await q('select monitor_v2.credential_status($1,$2) result',[who,id]))[0].result;
 const change=async(revision,hash,who=owner)=>(await q('select monitor_v2.change_credential_cas($1,$2,$3,$4) result',[who,id,revision,hash]))[0].result;
 assert.deepEqual(await status(owner),{revision:'1',revoked:false});
 await assert.rejects(status(other),/device not owned/);
 await assert.rejects(change(1,replacement,other),/device not owned/);
 assert.deepEqual(await change(1,replacement),{ok:true,revision:'2'});
 assert.deepEqual(await change(1,replacement),{ok:true,revision:'2'});
 await assert.rejects(q('select monitor_v2.enroll_device($1,$2,$3)',[code,key,id]),/invalid credential/);
 await assert.rejects(q('select monitor_v2.check_credential($1,$2)',[key,id]),/invalid credential/);
 await q('select monitor_v2.check_credential($1,$2)',[replacement,id]);
 assert.deepEqual(await change(2,null),{ok:true,revision:'3'});
 assert.deepEqual(await change(2,null),{ok:true,revision:'3'});
 await assert.rejects(change(1,replacement),/credential revision changed/);
 await assert.rejects(q('select monitor_v2.check_credential($1,$2)',[replacement,id]),/invalid credential/);
 const fresh='2'.repeat(64);
 assert.deepEqual(await change(3,fresh),{ok:true,revision:'4'});
 await assert.rejects(change(2,null),/credential revision changed/);
 await q('select monitor_v2.check_credential($1,$2)',[fresh,id]);
 const expiredCode='3'.repeat(64);
 await q("select monitor_v2.issue_enrollment($1,$2,'expired')",[other,expiredCode]);
 await q("update monitor_v2.enrollment_codes set expires_at=now()-interval '1 second' where owner_id=$1",[other]);
 await assert.rejects(q('select monitor_v2.enroll_device($1,$2,$3)',[expiredCode,key,uuid()]),/expired enrollment/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 await assert.rejects(q('select * from monitor_v2.enrollment_codes'),/permission denied/);
 await assert.rejects(q('select monitor_v2.change_credential($1,$2,$3)',[owner,id,key]),/permission denied/);
 await assert.rejects(q('select monitor_v2.change_credential_cas($1,$2,$3,$4)',[owner,id,4,key]),/permission denied/);
 await assert.rejects(q('select monitor_v2.credential_status($1,$2)',[owner,id]),/permission denied/);
});
test('sustained alerts use source order, gaps, hysteresis and idempotent rule saves',async()=>{
 const b=uuid(),g=uuid(),make=items=>envelope(items,{boot_id:b,producer_id:g});
 const set=async(who=owner)=>(await q("select monitor_v2.set_alert_rule($1,$2,'cpu',true,80,5,20,30) result",[who,device]))[0].result;
 await assert.rejects(set(other),/device not owned/);await set();
 const point=(n,src,value)=>({...cpu(n,src),values:{cpu_pct:value,load1:1}});
 const incidents=async()=>q("select * from monitor_v2.alert_incidents where device_id=$1 and metric='cpu' order by opened_at,id",[device]);
 await ingest(make([point(1,10000,90),point(2,20000,92)]));
 assert.equal((await incidents()).length,0);
 const trigger=make([point(3,30000,95)]);const ack=await ingest(trigger);
 assert.equal((await incidents()).length,1);assert.equal((await incidents())[0].resolved_at,null);
 await set();assert.equal((await incidents())[0].resolved_at,null);
 await ingest(trigger);assert.equal((await incidents()).length,1);
 await ingest(make([point(4,15000,10),point(5,40000,77)]));
 assert.equal((await incidents())[0].resolved_at,null);
 const id=(await incidents())[0].id;
 await assert.rejects(q('select monitor_v2.ack_alert($1,$2,$3)',[other,device,id]),/device not owned/);
 await q('select monitor_v2.ack_alert($1,$2,$3)',[owner,device,id]);
 assert.ok((await incidents())[0].acknowledged_at);
 await ingest(make([point(6,50000,75)]));assert.ok((await incidents())[0].resolved_at);
 // A gap greater than 30s restarts the sustained-duration timer.
 await ingest(envelope([point(7,60000,95),point(8,100000,95)],{boot_id:b,producer_id:g,sent_uptime_ms:100000}));
 assert.equal((await incidents()).length,1);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+other+"'");
 assert.deepEqual(await incidents(),[]);
 await assert.rejects(q('select monitor_v2.set_alert_rule($1,$2,\'cpu\',true,80,5,20,30)',[other,device]),/permission denied/);
});
test('offline alert is opened by maintenance and closed only by active-producer receipt',async()=>{
 const b=uuid(),g=uuid(),old=uuid();
 const retired=envelope([],{boot_id:old,producer_id:uuid()});await ingest(retired);
 const current=envelope([],{boot_id:b,producer_id:g});await ingest(current);
 await db.exec('reset role');
 await q("update monitor_v2.device_live set last_active_receipt_at=now()-interval '4 minutes' where device_id=$1",[device]);
 await db.exec('set role service_role');
 await q('select monitor_v2.maintain_alerts($1,now())',[device]);
 const open=async()=>(await q("select count(*)::int n from monitor_v2.alert_incidents where device_id=$1 and metric='offline' and resolved_at is null",[device]))[0].n;
 assert.equal(await open(),1);
 await ingest({...retired,batch_id:uuid()});assert.equal(await open(),1);
 await ingest({...current,batch_id:uuid()});assert.equal(await open(),0);
});

test('billing clock endpoints are checked and actual boundary crossings are retained',async()=>{
 const b=uuid(),g=uuid();
 const boundary=Math.floor((Date.now()-600000)/900000)*900000;
 const at=ms=>new Date(boundary+ms).toISOString();
 const batch=envelope([
  {...traffic(1,0,10000,'31','7'),observed_at:at(10000),interval_start_at:at(-1000),detail:{clock_proof:proof()}},
  {...traffic(2,10000,20000,'41','8'),observed_at:at(20000),interval_start_at:at(-5000),detail:{clock_proof:proof()}},
  {...traffic(3,20000,30000,'51','9'),observed_at:at(30000)}
 ],{boot_id:b,producer_id:g,sent_uptime_ms:Date.now()-(boundary-1000)});
 assert.ok((await ingest(batch)).items.every(x=>x.status==='stored'));
 const rows=await q('select o.seq,o.clock_quality,o.interval_start_at from monitor_v2.observations o join monitor_v2.producers p on p.id=o.producer_key where p.boot_id=$1 order by o.seq',[b]);
 assert.deepEqual(rows.map(x=>Number(x.clock_quality)),[2,1,1]);
 const cross=await q('select * from monitor_v2.traffic_boundary where boot_id=$1',[b]);
 assert.equal(cross.length,1);
 assert.equal(cross[0].rx_bytes.toString(),'31');
 assert.equal(new Date(cross[0].start_at).getTime(),boundary-1000);
});
test('first reported valid timezone seeds policy once; quota changes are revisioned',async()=>{
 const id=uuid(),key='8'.repeat(64),b=uuid(),g=uuid();
 await q("insert into monitor_v2.devices values($1,$2,'timezone fixture')",[id,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[id,key]);
 const make=(seq,zone)=>envelope([item('structural',seq,10000*seq,{detail:{kind:'timezone',payload:{zone}}})],{device_id:id,boot_id:b,producer_id:g});
 const first=make(1,'Europe/Paris');await register(first,key);await ingest(first,key);
 const policy=async()=>(await q('select revision,timezone,quota_gb from monitor_v2.billing_policies where device_id=$1 order by revision desc limit 1',[id]))[0];
 assert.equal((await policy()).timezone,'Europe/Paris');
 await q('select monitor_v2.set_billing_policy($1,$2,1,8,$3,1000)',[owner,id,'Asia/Kolkata']);
 await ingest(make(2,'UTC'),key);
 assert.equal((await policy()).timezone,'Asia/Kolkata');
 assert.equal((await policy()).quota_gb,1000);
 const summary=(await q("select monitor_v2.monthly_usage_summary($1,'billing_cycle') result",[id]))[0].result;
 assert.equal(summary.quota_gb,1000);assert.equal(summary.billing_start_day,8);
});

test('registered producer that never uploads is detected offline',async()=>{
 const b=uuid(),g=uuid(),hello=envelope([],{boot_id:b,producer_id:g});
 await register(hello);registered.add(b+':'+g);
 await db.exec('reset role');
 await q("update monitor_v2.device_live set registered_at=now()-interval '4 minutes' where device_id=$1",[device]);
 await db.exec('set role service_role');
 await register(hello); // exact registration retry must not postpone detection
 await q('select monitor_v2.maintain_alerts($1,now())',[device]);
 const open=async()=>(await q("select count(*)::int n from monitor_v2.alert_incidents where device_id=$1 and metric='offline' and resolved_at is null",[device]))[0].n;
 assert.equal(await open(),1);
 await ingest(hello);
 assert.equal(await open(),0);
});
test('cancelled diagnostic is terminal, does not block a replacement, and rejects a late capture',async()=>{
 const b=uuid(),g=uuid(),id=uuid(),next=uuid(),make=items=>envelope(items,{boot_id:b,producer_id:g});
 await register(make([]));registered.add(b+':'+g);
 await q("select monitor_v2.request_diagnostic($1,$2,$3,'system')",[owner,device,id]);
 const poll=async()=>(await q('select monitor_v2.poll_diagnostic($1,$2,$3,$4,20000) result',[token,device,b,g]))[0].result;
 assert.equal((await poll()).request.id,id);
 const cancel=async(who=owner)=>(await q('select monitor_v2.cancel_diagnostic($1,$2,$3) result',[who,device,id]))[0].result;
 await assert.rejects(cancel(other),/device not owned/);
 assert.deepEqual(await cancel(),{ok:true});assert.deepEqual(await cancel(),{ok:true});
 assert.deepEqual(await poll(),{request:null});
 await q("select monitor_v2.request_diagnostic($1,$2,$3,'ppe')",[owner,device,next]);
 const late=make([item('diagnostics',1,30000,{detail:{kind:'system',request_id:id,snapshot:{fixture:true}}})]);
 const result=await ingest(late);
 assert.equal(result.items[0].reason,'diagnostic_request');
 assert.deepEqual(await ingest(late),result);
 const status=(await q('select monitor_v2.diagnostic_status($1) result',[device]))[0].result;
 assert.equal(status.find(r=>r.id===id).status,'cancelled');
 assert.equal((await poll()).request.id,next);
 await q('select monitor_v2.cancel_diagnostic($1,$2,$3)',[owner,device,next]);
});

test('recovery serializes a fence against ingestion and preserves committed receipts',async()=>{
 const b=uuid(),g=uuid(),make=items=>envelope(items,{boot_id:b,producer_id:g});
 const committed=make([traffic(1,0,10000,'123','0')]);
 const ack=await ingest(committed);
 const recover=async(batch,key=token)=>(await q('select monitor_v2.recover_batch($1,$2,$3,$4,$5) result',[key,batch.device_id,batch.boot_id,batch.producer_id,batch.batch_id]))[0].result;
 assert.deepEqual(await recover(committed),ack);
 const pending=make([traffic(2,10000,20000,'456','0'),cpu(1)]);
 const before=await count('receipts');
 const fence=await recover(pending);
 assert.deepEqual(fence,{schema_version:2,device_id:device,batch_id:pending.batch_id,abandoned:true});
 assert.deepEqual(await recover(pending),fence);
 await assert.rejects(ingest(pending),/batch fenced/);
 assert.equal(await count('receipts'),before);
 const split=await ingest(make([pending.items[0]]));
 assert.equal(split.items[0].status,'stored');
 await ingest(make([pending.items[1]]));
 assert.equal((await ingest(make([pending.items[0]]))).items[0].status,'duplicate');
 await assert.rejects(recover(pending,'b'.repeat(64)),/invalid credential/);
 const otherGeneration=make([]);otherGeneration.producer_id=uuid();
 await register(otherGeneration);
 await assert.rejects(recover({...pending,producer_id:otherGeneration.producer_id}),/recovery identity conflict/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 await assert.rejects(recover(pending),/permission denied/);
 await assert.rejects(q('select * from monitor_v2.batch_fences'),/permission denied/);
 await db.exec('reset role;set role service_role');
 await q("update monitor_v2.storage_health set allocated_bytes=335544320");
 assert.deepEqual(await recover(committed),ack);
 assert.deepEqual(await recover(pending),fence);
 await q("update monitor_v2.storage_health set allocated_bytes=0");
 await db.exec('reset role');
 await q("update monitor_v2.batch_fences set fenced_at=now()-interval '10 days' where batch_id=$1",[pending.batch_id]);
 await db.exec('set role service_role');
 const reclaimed=(await q('select monitor_v2.reclaim($1,5000) result',[device]))[0].result;
 assert.ok(reclaimed.batch_fences>=1);
});

test('registration challenge rejects delayed confirmations and preserves idempotent active identity',async()=>{
 const b1=uuid(),g1=uuid(),b2=uuid(),g2=uuid();
 const prepare=async(b,g)=>(await q('select monitor_v2.prepare_registration($1,$2,$3,$4,$5) result',[token,device,b,g,60000]))[0].result.challenge;
 const confirm=async(b,g,c)=>(await q('select monitor_v2.confirm_registration($1,$2,$3,$4,$5,$6) result',[token,device,b,g,61000,c]))[0].result;
 const old=await prepare(b1,g1),fresh=await prepare(b2,g2);
 const active=await confirm(b2,g2,fresh);
 assert.equal(active.active,true);
 await assert.rejects(confirm(b1,g1,old),/expired or superseded/);
 assert.deepEqual(await confirm(b2,g2,fresh),active);
 const expired=await prepare(uuid(),uuid());
 const eboot=uuid(),egen=uuid(),challenge=await prepare(eboot,egen);
 await q("update monitor_v2.registration_challenges set issued_at=now()-interval '61 seconds' where device_id=$1",[device]);
 await assert.rejects(confirm(eboot,egen,challenge),/expired or superseded/);
 assert.notEqual(expired,challenge);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 await assert.rejects(prepare(b1,g1),/permission denied/);
});


test('registration confirmation consumes its prepared admission, including the last window slot',async()=>{
 const boot=uuid(),generation=uuid();
 await q('update monitor_v2.credentials set window_start=clock_timestamp(),window_count=9 where device_id=$1',[device]);
 const ch=(await q('select monitor_v2.prepare_registration($1,$2,$3,$4,$5) result',[token,device,boot,generation,60000]))[0].result.challenge;
 const confirm=async()=>(await q('select monitor_v2.confirm_registration($1,$2,$3,$4,$5,$6) result',[token,device,boot,generation,61000,ch]))[0].result;
 const active=await confirm();
 assert.equal(active.active,true);assert.deepEqual(await confirm(),active);
 assert.equal((await q('select window_count from monitor_v2.credentials where device_id=$1',[device]))[0].window_count,10);
 await assert.rejects(q('select monitor_v2.prepare_registration($1,$2,$3,$4,$5)',[token,device,uuid(),uuid(),60000]),/rate limited/);
});

test('rotation invalidates an unused registration challenge',async()=>{
 // Use an independent credential so shared test identities remain intact.
 const d=uuid(),b=uuid(),g=uuid(),old='d'.repeat(64),fresh='e'.repeat(64);
 await q("insert into monitor_v2.devices values($1,$2,'rotation fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,old]);
 const prepare=async key=>(await q('select monitor_v2.prepare_registration($1,$2,$3,$4,$5) result',[key,d,b,g,60000]))[0].result.challenge;
 const confirm=async(key,ch)=>(await q('select monitor_v2.confirm_registration($1,$2,$3,$4,$5,$6) result',[key,d,b,g,61000,ch]))[0].result;
 const ch=await prepare(old);
 await q('select monitor_v2.change_credential($1,$2,$3)',[owner,d,fresh]);
 await assert.rejects(confirm(old,ch),/invalid credential/);
 await assert.rejects(confirm(fresh,ch),/expired or superseded/);
 assert.equal((await confirm(fresh,await prepare(fresh))).active,true);
});

test('diagnostic failures are terminal and distinguish capture failure from capacity shedding',async()=>{
 const b=uuid(),g=uuid(),make=items=>envelope(items,{boot_id:b,producer_id:g});
 const diag=(seq,snapshot)=>item('diagnostics',seq,10000+seq,{detail:{kind:'system',request_id:uuid(),snapshot}});
 const first=make([diag(1,{status:'unavailable_or_oversize'})]);
 await claimFixture(first);
 assert.equal((await ingest(first)).items[0].status,'stored');
 const status=async id=>(await q('select monitor_v2.diagnostic_status($1) result',[device]))[0].result.find(x=>x.id===id);
 assert.equal((await status(first.items[0].detail.request_id)).status,'failed');
 assert.equal((await status(first.items[0].detail.request_id)).failure_reason,'capture_unavailable');
 const next=make([diag(2,{fixture:true})]);await claimFixture(next);
 await q('update monitor_v2.storage_health set allocated_bytes=167772160');
 const ack=await ingest(next);assert.equal(ack.items[0].reason,'capacity_priority');
 assert.equal((await status(next.items[0].detail.request_id)).status,'failed');
 assert.equal((await status(next.items[0].detail.request_id)).failure_reason,'capacity_priority');
 assert.deepEqual(await ingest(next),ack);
 await q('update monitor_v2.storage_health set allocated_bytes=0');
});

test('diagnostic poll rate allowance cannot consume WAN upload allowance',async()=>{
 const b=uuid(),g=uuid(),make=items=>envelope(items,{boot_id:b,producer_id:g});
 await register(make([]));registered.add(b+':'+g);
 const poll=()=>q('select monitor_v2.poll_diagnostic($1,$2,$3,$4,$5)',[token,device,b,g,60000]);
 const before=(await q('select window_count from monitor_v2.credentials where device_id=$1',[device]))[0].window_count;
 for(let n=0;n<10;n++)await poll();
 await assert.rejects(poll(),/diagnostic poll rate limited/);
 assert.equal((await q('select window_count from monitor_v2.credentials where device_id=$1',[device]))[0].window_count,before);
 assert.equal((await ingest(make([traffic(1,0,10000,'10','0')]))).items[0].status,'stored');
});

test('coverage snapshots retain original per-stream counts in live and historical owner reads',async()=>{
 const b=uuid(),g=uuid(),make=items=>envelope(items,{boot_id:b,producer_id:g});
 const detail={coverage:{version:1,streams:{traffic:[2,1,3,0,4,1]}},local_loss_count:5,skipped_slots:2,server_rejected_count:4,reader_dropped_occurrences:null,queue_allocated_kb:16,adaptive_active:0,source_uptime_s:10};
 const batch=make([item('agent_health',1,10000,{status:'partial',detail})]);
 const ack=await ingest(batch);assert.equal(ack.items[0].status,'stored');
 assert.deepEqual(await ingest(batch),ack);
 const pk=(await q('select id from monitor_v2.producers where device_id=$1 and boot_id=$2 and producer_id=$3',[device,b,g]))[0].id;
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.deepEqual((await q('select detail from monitor_v2.collector_latest where device_id=$1 and stream_id=17',[device]))[0].detail,detail);
 assert.deepEqual((await q("select monitor_v2.observation_detail($1,$2,'agent_health',1) result",[device,pk]))[0].result,detail);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 assert.equal((await q("select monitor_v2.observation_detail($1,$2,'agent_health',1) result",[device,pk]))[0].result,null);
});

test('uplink ledgers preserve independent bytes on incomplete aggregate intervals and scope exact replay',async()=>{
 const d=uuid(),b=uuid(),g=uuid(),key=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'uplink fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,key]);
 const boundary=Math.floor((Date.now()-600000)/900000)*900000;
 const make=items=>envelope(items,{device_id:d,boot_id:b,producer_id:g,sent_uptime_ms:Date.now()-(boundary-12000)});
 await register(make([]),key);
 const send=batch=>ingest(batch,key);
 const role=(ifindex,rx,tx)=>({ifindex,rx_bytes_delta:rx,tx_bytes_delta:tx});
 const at=ms=>new Date(boundary+ms).toISOString();
 const obs=(seq,start,end,rx,tx,roles)=>({...traffic(seq,start,end,rx,tx),status:rx===null?'partial':'valid',detail:{uplinks:roles,clock_proof:proof()}});
 const first={...obs(1,0,10000,'30','9',{wan:role(1,'10','3'),usbwan:role(2,'20','6')}),interval_start_at:at(-12000),observed_at:at(-2000)};
 const second={...obs(2,10000,20000,null,null,{wan:role(1,'7','2')}),interval_start_at:at(-2000),observed_at:at(8000)};
 const third={...obs(3,20000,30000,null,null,{wan:role(1,'11','0')}),interval_start_at:at(8000),observed_at:at(18000)};
 const uncertain=obs(4,30000,40000,null,null,{usbwan:role(2,'13','1')});
 const batch=make([first,second,third,uncertain]);const ack=await send(batch);
 assert.ok(ack.items.every(i=>i.status==='stored'));assert.deepEqual(await send(batch),ack);
 assert.equal((await send(make([second]))).items[0].status,'duplicate');
 // A partially overlapping role must reject the entire mixed-scope observation.
 const overlap=obs(5,20000,35000,'50','0',{wan:role(1,'30','0'),usbwan:role(2,'20','0')});
 assert.equal((await send(make([overlap]))).items[0].reason,'traffic_overlap');
 const summary=async(scope,from=at(-900000),to=at(900000))=>(await q('select monitor_v2.traffic_summary($1,$2,$3,$4) result',[d,from,to,scope]))[0].result;
 assert.equal((await summary('combined')).rx_bytes_exact,'30');
 assert.equal((await summary('wan')).rx_bytes_exact,'28');
 assert.equal((await summary('usbwan')).rx_bytes_exact,'20');
 assert.equal((await summary('wan',at(-900000),at(0))).rx_possible_additional,'7');
 assert.equal((await summary('wan',at(0),at(900000))).rx_bytes_exact,'11');
 assert.equal((await summary('usbwan')).unallocated_all_retained.rx_bytes,'13');
 assert.equal((await summary('combined')).unallocated_all_retained.rx_bytes,null);
 const rows=await q('select scope,start_ms,end_ms from monitor_v2.traffic_intervals where device_id=$1 order by scope,start_ms',[d]);
 assert.deepEqual(rows.map(r=>[r.scope,Number(r.start_ms),Number(r.end_ms)]),[['combined',0,10000],['ifindex:1',0,30000],['ifindex:2',0,10000],['ifindex:2',30000,40000],['usbwan',0,10000],['usbwan',30000,40000],['wan',0,30000]]);
 await assert.rejects(send(make([obs(6,40000,50000,'999','0',{wan:role(1,'1','0')})])),/aggregate differs/);
 await assert.rejects(send(make([obs(7,40000,50000,null,null,{wan:role(1,'1','0'),usbwan:role(1,'1','0')})])),/shared uplink/);
 await assert.rejects(send(make([obs(8,40000,50000,null,null,{wan:role(1,'00','0')})])),/invalid uplink/);
 await assert.rejects(send(make([obs(9,40000,50000,null,null,{lan:role(1,'1','0')})])),/invalid uplink/);
 const monthly=async(scope)=>(await q("select monitor_v2.monthly_usage_summary($1,'billing_cycle',now(),null,$2) result",[d,scope]))[0].result;
 assert.equal((await monthly('wan')).scope,'wan');
 await assert.rejects(monthly('invented'),/invalid traffic scope/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.equal((await summary('wan')).rx_bytes_exact,'28');
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 await assert.rejects(summary('wan'),/device not owned/);
});
test('scoped ledger maintenance respects per-table limits even when keys share a timestamp',async()=>{
 const d=uuid(),b=uuid(),g=uuid(),key=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'scoped reclaim fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,key]);
 await register(envelope([],{device_id:d,boot_id:b,producer_id:g}),key);
 await db.exec('reset role');
 await q("update monitor_v2.boot_anchors set estimated_boot_at=now()-interval '500 days' where device_id=$1",[d]);
 for(const scope of ['combined','wan','usbwan']){
  await q("insert into monitor_v2.traffic_intervals values($1,$2,0,10000,$3)",[d,b,scope]);
  await q("select monitor_v2.account_traffic($1,$2,0,10000,1,0,'2024-01-01 UTC'::timestamptz,'2024-01-01 UTC'::timestamptz+interval '10 seconds',now(),$3)",[d,b,scope]);
  await q("insert into monitor_v2.traffic_unallocated(device_id,received_day,scope) values($1,current_date-500,$2)",[d,scope]);
  await q("select monitor_v2.store_boundary($1,$2,0,'2024-01-01 UTC'::timestamptz,'2024-01-01 UTC'::timestamptz+interval '10 seconds',10000,1,null,$3)",[d,b,scope]);
 }
 await db.exec('set role service_role');
 const result=(await q('select monitor_v2.reclaim($1,1) result',[d]))[0].result;
 for(const k of ['traffic_guards','billing_buckets','billing_boundaries','unallocated_days'])assert.equal(result[k],1,k);
 for(const table of ['traffic_intervals','traffic_unallocated'])assert.equal((await q('select count(*)::int n from monitor_v2.'+table+' where device_id=$1',[d]))[0].n,2,table);
 assert.equal((await q("select count(*)::int n from monitor_v2.traffic_buckets where device_id=$1",[d]))[0].n,0);
 // Physical packed bucket and boundary rows have one expiry time for all scopes.
 assert.equal((await q('select count(*)::int n from monitor_v2.traffic_boundary where device_id=$1',[d]))[0].n,0);
});

test('boundary packing preserves separate scopes, zero/null, distinct endpoints and uniqueness',async()=>{
 const d=uuid(),b=uuid();
 await q("insert into monitor_v2.devices values($1,$2,'boundary packing fixture')",[d,owner]);
 const epoch=Math.floor((Date.now()-86400000)/900000)*900000;
 const at=ms=>new Date(epoch+ms).toISOString();
 const store=(scope,rx,tx,start=0,end=10000,wallStart=-5000,wallEnd=5000)=>q('select monitor_v2.store_boundary($1,$2,$3,$4,$5,$6,$7,$8,$9)',[d,b,start,at(wallStart),at(wallEnd),end-start,rx,tx,scope]);
 await assert.rejects(store('combined','1','0'),/unknown boundary boot/);
 await q('insert into monitor_v2.boot_anchors(device_id,boot_id,estimated_boot_at) values($1,$2,$3)',[d,b,at(0)]);
 await store('combined','18446744073709551615','0');
 await store('wan','0',null);
 await store('usbwan',null,'5');
 let rows=await q('select * from monitor_v2.traffic_boundary where device_id=$1',[d]);
 assert.equal(rows.length,1);
 assert.equal(rows[0].rx_bytes.toString(),'18446744073709551615');
 assert.equal(rows[0].tx_bytes.toString(),'0');
 assert.equal(rows[0].wan_rx_bytes.toString(),'0');
 assert.equal(rows[0].wan_tx_bytes,null);
 assert.equal(rows[0].usbwan_rx_bytes,null);
 assert.equal(rows[0].usbwan_tx_bytes.toString(),'5');
 await assert.rejects(store('wan','1',null),/duplicate boundary scope identity/);
 await assert.rejects(store('wan','1',null,0,20000,-5000,15000),/unique|duplicate/i);
 // Different scopes may report different endpoints for the same start.
 await store('wan','9','2',20000,30000,895000,905000);
 await store('usbwan','7','3',20000,40000,895000,915000);
 rows=await q('select * from monitor_v2.traffic_boundary where device_id=$1',[d]);
 assert.equal(rows.length,3);
 // A second device can legally reuse the exact same boot UUID and scope
 // identity. It must receive an independent key, not collide or merge.
 const d2=uuid();
 await q("insert into monitor_v2.devices values($1,$2,'same boot UUID fixture')",[d2,owner]);
 await q('insert into monitor_v2.boot_anchors(device_id,boot_id,estimated_boot_at) values($1,$2,$3)',[d2,b,at(0)]);
 await q("select monitor_v2.store_boundary($1,$2,0,$3,$4,10000,6,0,'combined')",[d2,b,at(-5000),at(5000)]);
 const otherRow=(await q('select boot_key from monitor_v2.traffic_boundary where device_id=$1',[d2]))[0];
 assert.notEqual(String(otherRow.boot_key),String(rows[0].boot_key));
 await assert.rejects(q('insert into monitor_v2.traffic_boundary(device_id,boot_id,boot_key,start_ms,start_at,end_at,duration_ms,rx_bytes) values($1,$2,$3,90000,$4,$5,10000,1)',[d2,b,rows[0].boot_key,at(0),at(10000)]),/foreign key/i);
 const summary=async(scope,from=at(-10000),to=at(920000))=>(await q('select monitor_v2.traffic_summary($1,$2,$3,$4) result',[d,from,to,scope]))[0].result;
 assert.equal((await summary('combined')).rx_bytes_exact,'18446744073709551615');
 assert.equal((await summary('wan')).rx_bytes_exact,'9');
 assert.equal((await summary('usbwan')).tx_bytes_exact,'8');
 const sliced=await summary('usbwan',at(900000),at(910000));
 assert.equal(sliced.rx_bytes_exact,null);
 assert.equal(sliced.rx_possible_additional,'7');
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+other+"'");
 await assert.rejects(summary('wan'),/device not owned/);
 await assert.rejects(store('wan','1',null,40000,50000),/permission denied/);
 assert.equal((await q('select count(*)::int n from monitor_v2.traffic_boundary where device_id=$1',[d]))[0].n,0);
});

test('fresh boot-consistent clock evidence is required for calendar attribution; exact bytes survive downgrade',async()=>{
 const d=uuid(),b=uuid(),g=uuid(),key=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 const anchor=Math.floor((Date.now()-3600000)/900000)*900000;
 const at=ms=>new Date(anchor+ms).toISOString();
 await q("insert into monitor_v2.devices values($1,$2,'clock fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,key]);
 const make=items=>envelope(items,{device_id:d,boot_id:b,producer_id:g,sent_uptime_ms:Date.now()-anchor});
 await register(make([]),key);
 const observation=(seq,start,claim,shift=0)=>({...traffic(seq,start,start+10000,'10','0'),observed_at:at(start+10000+shift),interval_start_at:at(start+shift),detail:{clock_proof:claim}});
 const items=[
  observation(1,10000,proof(0,10000)),
  observation(2,20000,null),
  observation(3,30000,{...proof(20000),end_epoch:uuid()}),
  observation(4,40000,proof(41000)), // evidence after interval start
  observation(5,50000,proof(50000,60001)), // future evidence
  observation(6,60000,proof(60000,59000)), // backward evidence
  observation(7,70000,proof(70000),-600000), // wrong boot offset
  observation(8,1810000,proof(0)), // stale endpoints
  observation(9,1820000,proof(1810000,1825000)),
  observation(10,1830000,{...proof(1820000),start_sync_ms:'bad'}),
 ];
 const batch=make(items),ack=await ingest(batch,key);
 assert.ok(ack.items.every(x=>x.status==='stored'));
 assert.deepEqual(await ingest(batch,key),ack);
 const rows=await q('select seq,clock_quality from monitor_v2.observations where producer_key=(select id from monitor_v2.producers where device_id=$1) order by seq',[d]);
 assert.deepEqual(rows.map(r=>Number(r.clock_quality)),[2,1,1,1,1,1,1,1,2,1]);
 const summary=(await q('select monitor_v2.traffic_summary($1,$2,$3) result',[d,at(0),at(3600000)]))[0].result;
 assert.equal(summary.rx_bytes_exact,'20');assert.equal(summary.unallocated_all_retained.rx_bytes,'80');
 assert.equal(summary.unallocated_all_retained.rx_reported_interval_ms,'80000');
});

test('wall coverage unions reported overlaps across clock epochs, scopes and boots without changing byte totals',async()=>{
 const d=uuid(),b=uuid(),g=uuid(),key=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 const boundary=Math.floor((Date.now()-600000)/900000)*900000;
 const at=ms=>new Date(boundary+ms).toISOString();
 await q("insert into monitor_v2.devices values($1,$2,'wall coverage fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,key]);
 const make=(items,bootId=b,producerId=g,anchor=boundary-12000)=>envelope(items,{device_id:d,boot_id:bootId,producer_id:producerId,sent_uptime_ms:Date.now()-anchor});
 await register(make([]),key);
 const row=(ifindex,rx,tx)=>({ifindex,rx_bytes_delta:rx,tx_bytes_delta:tx});
 const first={...traffic(1,0,10000,'30','9'),interval_start_at:at(-12000),observed_at:at(-2000),detail:{clock_proof:proof(),uplinks:{wan:row(1,'10','3'),usbwan:row(2,'20','6')}}};
 const second={...traffic(2,10000,20000,null,null),status:'partial',interval_start_at:at(-7000),observed_at:at(3000),detail:{clock_proof:proof(10000),uplinks:{wan:row(1,'7','2')}}};
 const third={...traffic(3,20000,30000,'11',null),status:'partial',interval_start_at:at(3000),observed_at:at(13000),detail:{clock_proof:proof(20000)}};
 const uncertain=traffic(4,30000,40000,'99','0');
 const batch=make([first,second,third,uncertain]);const ack=await ingest(batch,key);
 assert.ok(ack.items.every(i=>i.status==='stored'));assert.deepEqual(await ingest(batch,key),ack);
 // Different boot has an independently admitted monotonic interval but
 // overlaps the first boot's reported wall interval. Coverage must union.
 const b2=uuid(),g2=uuid();
 const reboot={...traffic(1,0,10000,'13','5'),interval_start_at:at(0),observed_at:at(10000),detail:{clock_proof:proof()}};
 const next=make([reboot],b2,g2,boundary);
 await register(next,key);assert.equal((await ingest(next,key)).items[0].status,'stored');
 const summary=async(scope,from=-15000,to=15000)=>(await q('select monitor_v2.traffic_summary($1,$2,$3,$4) result',[d,at(from),at(to),scope]))[0].result;
 const c=await summary('combined');
 assert.deepEqual(c.wall_coverage,{elapsed_ms:'30000',rx_observed_wall_ms:'23000',tx_observed_wall_ms:'20000',rx_unconfirmed_ms:'7000',tx_unconfirmed_ms:'10000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false});
 // Neither splitting nor unioning coverage changes the byte attribution.
 assert.equal(c.rx_bytes_exact,null);
 assert.equal(c.rx_possible_additional,'54');
 const full=await summary('combined',-900000,900000);
 assert.equal(full.rx_bytes_exact,'54');assert.equal(full.tx_bytes_exact,'14');
 assert.equal(full.unallocated_all_retained.rx_bytes,'99');
 const wan=await summary('wan');assert.equal(wan.wall_coverage.rx_observed_wall_ms,'15000');
 assert.equal(wan.wall_coverage.tx_observed_wall_ms,'15000');
 assert.equal((await summary('usbwan')).wall_coverage.rx_observed_wall_ms,'10000');
 const clipped=await summary('combined',-1000,6000);
 assert.equal(clipped.wall_coverage.rx_observed_wall_ms,'6000'); // gap [-1000,0)
 assert.equal(clipped.wall_coverage.tx_observed_wall_ms,'6000');
 const coverageOnly=await q("select rx_count,tx_count,rx_wall::text rx,tx_wall::text tx from monitor_v2.traffic_buckets where device_id=$1 and scope='wan' and bucket=$2",[d,at(0)]);
 assert.deepEqual(coverageOnly,[{rx_count:0,tx_count:0,rx:'{[0,3000)}',tx:'{[0,3000)}'}]);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.deepEqual((await summary('combined')).wall_coverage,c.wall_coverage);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 await assert.rejects(summary('combined'),/device not owned/);
});
test('wall coverage cap is bounded, monotonic and conservatively disclosed; bytes are not capped',async()=>{
 const d=uuid(),b=uuid();
 await q("insert into monitor_v2.devices values($1,$2,'fragment cap fixture')",[d,owner]);
 const anchor=Math.floor((Date.now()-3600000)/900000)*900000;
 const at=ms=>new Date(anchor+ms).toISOString();
 const account=async(start,end,rx,tx,scope='combined')=>q('select monitor_v2.account_traffic($1,$2,$3,$4,$5,$6,$7,$8,now(),$9)',[d,b,start,end,rx,tx,at(start),at(end),scope]);
 for(let i=0;i<25;i++)await account(i*2000,i*2000+1000,'10',null);
 const summary=async(from=0,to=900000)=>(await q('select monitor_v2.traffic_summary($1,$2,$3) result',[d,at(from),at(to)]))[0].result;
 let v=await summary();
 assert.equal(v.rx_bytes_exact,'250');assert.equal(v.tx_bytes_exact,null);
 assert.equal(v.wall_coverage.rx_observed_wall_ms,'16000');
 assert.equal(v.wall_coverage.tx_observed_wall_ms,'0');
 assert.equal(v.wall_coverage.rx_fragment_limit,true);
 assert.equal(v.wall_coverage.tx_fragment_limit,false);
 assert.equal(v.wall_coverage.rx_unconfirmed_ms,'884000');
 const count=async()=>(await q("select count(*)::int n from monitor_v2.traffic_buckets b cross join lateral unnest(b.rx_wall) where b.device_id=$1",[d]))[0].n;
 assert.equal(await count(),16);
 // Closing all gaps later can recover recorded coverage; sticky flag
 // is conservative since previously dropped fragments are not remembered.
 await account(0,50000,'3','0');
 v=await summary();
 assert.equal(v.rx_bytes_exact,'253');assert.equal(v.tx_bytes_exact,'0');
 assert.equal(v.wall_coverage.rx_observed_wall_ms,'50000');assert.equal(v.wall_coverage.tx_observed_wall_ms,'50000');
 assert.equal(v.wall_coverage.rx_fragment_limit,true);assert.equal(await count(),1);
});
test('reported wall coverage clips submillisecond boundaries and excludes future time',async()=>{
 const d=uuid(),b=uuid();
 await q("insert into monitor_v2.devices values($1,$2,'coverage clipping fixture')",[d,owner]);
 const anchor=Math.floor((Date.now()-3600000)/900000)*900000;
 const base=new Date(anchor).toISOString().slice(0,19);
 await q('select monitor_v2.account_traffic($1,$2,0,1000,1,null,$3,$4,now())',[d,b,base+'.000500Z',base+'.999500Z']);
 const summary=async(from,to)=>(await q('select monitor_v2.traffic_summary($1,$2,$3) result',[d,from,to]))[0].result.wall_coverage;
 const v=await summary(base+'.000000Z',base+'.999900Z');
 assert.equal(v.elapsed_ms,'999');assert.equal(v.rx_observed_wall_ms,'998');assert.equal(v.rx_unconfirmed_ms,'1');
 const tiny=await summary(base+'.000100Z',base+'.000900Z');
 assert.equal(tiny.elapsed_ms,'0');assert.equal(tiny.rx_observed_wall_ms,'0');
 const future=await summary(new Date(Date.now()+86400000),new Date(Date.now()+172800000));
 assert.equal(future.elapsed_ms,'0');assert.equal(future.rx_unconfirmed_ms,'0');
 const old=await summary(new Date(Date.now()-402*86400000),new Date(Date.now()-401*86400000));
 assert.equal(old.retention_limited,true);assert.equal(old.rx_observed_wall_ms,'0');
 const elapsed=await summary(new Date(Date.now()-10000),new Date(Date.now()+86400000));
 assert.ok(Number(elapsed.elapsed_ms)>=10000&&Number(elapsed.elapsed_ms)<20000);
});

test('notification outbox is opt-in, deduplicated, owner-scoped, bounded and lease-fenced',async()=>{
 const d=uuid(),a=uuid(),b=uuid(),key=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'outbox fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,key]);
 const queue=()=>q('select * from monitor_v2.notification_outbox where device_id=$1 order by event',[d]);
 const claim=async(who=owner)=>(await q('select monitor_v2.claim_notifications($1,5) result',[who]))[0].result;
 const finish=async(row,ok)=>(await q('select monitor_v2.finish_notification($1,$2,$3,$4,$5) result',[row.device_id,row.incident_id,row.event,row.lease_id,ok]))[0].result;
 await q("insert into monitor_v2.alert_incidents(device_id,id,metric,opened_at) values($1,$2,'cpu',now())",[d,a]);
 assert.deepEqual(await queue(),[]);
 await assert.rejects(q('select monitor_v2.set_notification_enabled($1,$2,true)',[other,d]),/device not owned/);
 await q('select monitor_v2.set_notification_enabled($1,$2,true)',[owner,d]);
 await q("insert into monitor_v2.alert_incidents(device_id,id,metric,opened_at) values($1,$2,'memory',now())",[d,b]);
 assert.equal((await queue()).length,1);
 assert.deepEqual(await claim(other),[]);
 const [first]=await claim();assert.equal(first.incident_id,b);assert.equal(first.attempts,1);
 assert.deepEqual(await claim(),[]);
 assert.equal(await finish({...first,lease_id:uuid()},true),false);
 assert.equal(await finish(first,false),true);
 assert.deepEqual(await claim(),[]);
 for(let attempt=2;attempt<=5;attempt++){
  await q("update monitor_v2.notification_outbox set available_at=now()-interval '1 second' where device_id=$1",[d]);
  const [next]=await claim();assert.equal(next.attempts,attempt);
  assert.equal(await finish(first,true),false);
  assert.equal(await finish(next,false),true);
 }
 assert.ok((await queue())[0].failed_at);
 assert.deepEqual(await claim(),[]);
 await q('update monitor_v2.alert_incidents set resolved_at=now() where device_id=$1 and id=$2',[d,b]);
 await q('update monitor_v2.alert_incidents set resolved_at=now() where device_id=$1 and id=$2',[d,b]);
 assert.equal((await queue()).length,2);
 const [resolution]=await claim();assert.equal(resolution.event,'resolved');
 assert.equal(await finish(resolution,true),true);assert.equal(await finish(resolution,true),false);
 await q("update monitor_v2.notification_outbox set created_at=now()-interval '3 days' where device_id=$1",[d]);
 await q('select monitor_v2.reclaim_notifications($1,now())',[d]);
 assert.deepEqual(await queue(),[]);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 await assert.rejects(queue(),/permission denied/);
 await assert.rejects(claim(),/permission denied/);
 await db.exec('reset role;set role service_role');
 await q('select monitor_v2.change_credential($1,$2,null)',[owner,d]);
 assert.equal((await q('select count(*)::int n from monitor_v2.notification_enabled where device_id=$1',[d]))[0].n,0);
});

test('notification queue caps retained transitions and prevents early resolution claims',async()=>{
 const d=uuid(),a=uuid(),b=uuid(),key=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'bounded notifications')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,key]);
 await q("insert into monitor_v2.alert_incidents(device_id,id,metric,opened_at) values($1,$2,'cpu',now())",[d,a]);
 await q('select monitor_v2.set_notification_enabled($1,$2,true)',[owner,d]);
 await q('update monitor_v2.alert_incidents set resolved_at=now() where device_id=$1 and id=$2',[d,a]);
 await q("insert into monitor_v2.alert_incidents(device_id,id,metric,opened_at) values($1,$2,'cpu',now())",[d,b]);
 await q('update monitor_v2.alert_incidents set resolved_at=now() where device_id=$1 and id=$2',[d,b]);
 const claim=async()=>(await q('select monitor_v2.claim_notifications($1,10) result',[owner]))[0].result;
 const [first,...rest]=await claim();
 assert.equal(first.event,'opened');assert.equal(first.incident_id,b);assert.equal(rest.length,0);
 assert.deepEqual(await claim(),[]);
 await q('select monitor_v2.finish_notification($1,$2,$3,$4,true)',[d,b,'opened',first.lease_id]);
 assert.equal((await claim())[0].event,'resolved');
 await q("insert into monitor_v2.alert_incidents(device_id,metric,opened_at,resolved_at) select $1,'cpu',now(),now() from generate_series(1,300)",[d]);
 assert.equal((await q('select count(*)::int n from monitor_v2.notification_outbox where device_id=$1',[d]))[0].n,256);
 assert.equal(String((await q('select suppressed_count from monitor_v2.notification_enabled where device_id=$1',[d]))[0].suppressed_count),'47');
 await q('select monitor_v2.set_notification_enabled($1,$2,false)',[owner,d]);
 assert.deepEqual(await claim(),[]);
 assert.equal((await q('select count(*)::int n from monitor_v2.notification_outbox where device_id=$1',[d]))[0].n,0);
});

test('expiry removes the newer resolution of an unattempted opening',async()=>{
 const d=uuid(),id=uuid(),key=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'expiry fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,key]);
 await q('select monitor_v2.set_notification_enabled($1,$2,true)',[owner,d]);
 await q("insert into monitor_v2.alert_incidents(device_id,id,metric,opened_at) values($1,$2,'cpu',now())",[d,id]);
 await q('update monitor_v2.alert_incidents set resolved_at=now() where device_id=$1 and id=$2',[d,id]);
 await q("update monitor_v2.notification_outbox set created_at=now()-interval '49 hours' where device_id=$1 and event='opened'",[d]);
 assert.equal((await q('select count(*)::int n from monitor_v2.notification_outbox where device_id=$1',[d]))[0].n,2);
 await q('select monitor_v2.reclaim_notifications($1,now())',[d]);
 assert.equal((await q('select count(*)::int n from monitor_v2.notification_outbox where device_id=$1',[d]))[0].n,0);
});
test('shared receipt/block index retains detail-free observations and hides expired details',async()=>{
 const d=uuid(),b=uuid(),g=uuid(),key=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'shared block index fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,key]);
 const make=items=>envelope(items,{device_id:d,boot_id:b,producer_id:g});
 await register(make([]),key);
 const send=async batch=>(await q('select monitor_v2.ingest($1,$2::jsonb) result',[key,JSON.stringify(batch)]))[0].result;
 const heartbeat=make([]);await send(heartbeat);
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks b join monitor_v2.receipts r using(id) where r.batch_id=$1',[heartbeat.batch_id]))[0].n,0);
 const plain=make([item('temperature',1,10000,{values:{temp_c:42}})]);const plainAck=await send(plain);
 const plainId=(await q('select id from monitor_v2.receipts where batch_id=$1',[plain.batch_id]))[0].id;
 assert.deepEqual((await q('select items from monitor_v2.observation_blocks where id=$1',[plainId]))[0].items,[]);
 const mixed=make([cpu(),item('memory',1,10000,{values:{mem_total_kb:444272,mem_available_kb:120000}})]);
 const ack=await send(mixed);
 const rk=(await q('select id from monitor_v2.receipts where batch_id=$1',[mixed.batch_id]))[0].id;
 await db.exec('reset role');
 await q("update monitor_v2.receipts set received_at=now()-interval '4 days' where id=$1",[rk]);
 await db.exec('set role service_role');
 await q('select monitor_v2.reclaim($1,1)',[d]);
 assert.deepEqual((await q('select items from monitor_v2.observation_blocks where id=$1',[rk]))[0].items,[null]);
 assert.equal((await q('select count(*)::int n from monitor_v2.observations where receipt_key=$1 and detail_offset is null',[rk]))[0].n,1);
 await assert.rejects(q('delete from monitor_v2.observation_blocks where id=$1',[rk]),/foreign key constraint/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.equal((await q('select items from monitor_v2.observation_blocks where id in ($1,$2)',[rk,plainId])).length,0);
 await db.exec('reset role;set role service_role');
 await q('select monitor_v2.reclaim($1,1)',[d]);
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks where id=$1',[rk]))[0].n,0);
 assert.deepEqual(await send(mixed),ack);
 assert.deepEqual(await send(plain),plainAck);
});

// Fixed synthetic rich-history fixtures.
const wifi=(radios,available=true)=>({wifi:{available,interfaces_complete:true,radios},wifi_uptime_s:120});
const radio=(name,signal,busy)=>({
 name,stations_available:signal!==undefined,clients:[],
 ...(signal!==undefined?{stations:1,signal_samples:1,signal_avg_dbm:signal}:{}),
 survey:busy!==undefined?{frequency:5180,window_s:30,interval_busy_pct:busy}:{}
});
const probe=(available,reachable,latency)=>({
 connectivity:{ipv4:{
  observation_uptime_s:120,available,
  ...(available?{reachable,packets_sent:2,packets_received:reachable?2:0,loss_pct:reachable?0:100,...(latency===undefined?{}:{latency_ms:latency})}:{reason:'probe_failed_or_incomplete'})
 }},connectivity_uptime_s:120
});
const psi=(scope,avg10)=>({resource:'memory',scope,avg10,avg60:null,avg300:null,total_usec:10000,delta_usec:1000,interval_pct:0.1});
const pressure=(some,full)=>({memory_activity:{uptime_s:120,window_s:30,vm:[],slab:{total_kb:null,reclaimable_kb:null,unreclaimable_kb:null,reclaimable_delta_kb:null,unreclaimable_delta_kb:null},swap:{total_kb:null,free_kb:null},psi:[psi('some',some),psi('full',full)],zram:[]},softnet:{uptime_s:120,window_s:30,cores:[],softirq:[],invalid_rows:0,omitted_rows:0},source_uptime_s:120});
const queue=(interfaceName,handle,peak,avg,kind='cake')=>({kind,interface:interfaceName,handle,attachment:'root',bytes:'1000',packets:'10',drops:'0',overlimits:'0',requeues:'0',backlog_bytes:'0',backlog_packets:'0',ecn_marks:null,bandwidth_bps:27000000,rate_mode:'limited',capacity_estimate_bps:null,max_tin_avg_delay_ms:avg,max_tin_peak_delay_ms:peak});
const sqm=(qdiscs)=>({qdisc_status:qdiscs===null?'unavailable':'observed',qdiscs,qdisc_uptime_s:120});
const conntrack=(count,max)=>({firewall:{conntrack_count:count,conntrack_max:max,flow_offloading:null,flow_offloading_hw:null},source_uptime_s:120});
const fixtureCases=[
 {stream:'pressure',code:4,status:'partial',detail:pressure(0,2.5),expected:[0,2.5]},
 {stream:'pressure',code:4,status:'partial',detail:pressure(null,0),expected:[null,0]},
 {stream:'pressure',code:4,status:'unavailable',detail:{collection_failure:true},expected:[null,null]},
 {stream:'connectivity',code:6,status:'valid',detail:probe(true,true,0),expected:[0,100]},
 {stream:'connectivity',code:6,status:'partial',detail:probe(true,false,undefined),expected:[null,0]},
 {stream:'connectivity',code:6,status:'unavailable',detail:probe(false,undefined,undefined),expected:[null,null]},
 {stream:'connectivity',code:6,status:'skipped',detail:{connectivity:{reason:'optional probes disabled'},connectivity_uptime_s:120},expected:[null,null]},
 {stream:'wifi',code:7,status:'valid',detail:wifi([radio('wlan0',-45,0),radio('wlan1',-70,85)]),expected:[-70,85]},
 {stream:'wifi',code:7,status:'partial',detail:wifi([radio('wlan0',undefined,85)]),expected:[null,85]},
 {stream:'wifi',code:7,status:'partial',detail:wifi([radio('wlan0',-70,undefined)]),expected:[-70,null]},
 {stream:'wifi',code:7,status:'valid',detail:wifi([]),expected:[null,null]},
 {stream:'wifi',code:7,status:'unavailable',detail:wifi([],false),expected:[null,null]},
 {stream:'sqm',code:8,status:'partial',detail:sqm([queue('wan','1:',3,1),queue('ifb','2:',8,2),queue('lan','3:',50,45,'fq_codel')]),expected:[8,2]},
 {stream:'sqm',code:8,status:'partial',detail:sqm([]),expected:[null,null]},
 {stream:'sqm',code:8,status:'unavailable',detail:sqm(null),expected:[null,null]},
 {stream:'conntrack',code:12,status:'valid',detail:conntrack(0,100),expected:[0,0]},
 {stream:'conntrack',code:12,status:'valid',detail:conntrack(120,100),expected:[120,120]},
 {stream:'conntrack',code:12,status:'partial',detail:conntrack(7,0),expected:[7,null]},
 {stream:'conntrack',code:12,status:'partial',detail:conntrack(null,100),expected:[null,null]},
 {stream:'conntrack',code:12,status:'unavailable',detail:conntrack(null,null),expected:[null,null]}
];

test('rich projections preserve independent fields, zero, missing and bounded identities',async()=>{
 const codes={valid:1,partial:2,unavailable:3,unsupported:4,skipped:5};
 for(const c of fixtureCases){
  const [r]=await q('select * from monitor_v2.rich_history_gauges($1,$2,$3::jsonb)',[c.code,codes[c.status],JSON.stringify(c.detail)]);
  assert.deepEqual([r.gauge,r.secondary],c.expected,c.stream+':'+c.status);
 }
 for(const detail of [null,{}, {wifi:{available:true,radios:'bad'}},{wifi:{available:true,radios:Array(5).fill(radio('wlan0',-70,10))}}]){
  const [r]=await q('select * from monitor_v2.rich_history_gauges(7,1,$1::jsonb)',[JSON.stringify(detail)]);
  assert.deepEqual([r.gauge,r.secondary],[null,null]);
 }
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 await assert.rejects(q("select * from monitor_v2.rich_history_gauges(7,1,'{}')"),/permission denied/);
});
test('rich accepted observations accumulate once across all UTC tiers, including missing detail',async()=>{
 const d=uuid(),b=uuid(),g=uuid(),key=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'rich history fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,key]);
 const make=items=>envelope(items,{device_id:d,boot_id:b,producer_id:g});
 await register(make([]),key);
 const send=async batch=>(await q('select monitor_v2.ingest($1,$2::jsonb) result',[key,JSON.stringify(batch)]))[0].result;
 const batch=make([item('wifi',1,10000,{detail:wifi([radio('wlan0',-70,0)])}),item('wifi',2,20000,{status:'partial',detail:wifi([radio('wlan0',undefined,80)])}),item('wifi',3,30000,{status:'unavailable',detail:{}}),item('pressure',1,10000,{detail:pressure(0,2.5)}),item('connectivity',1,10000,{detail:probe(true,true,10)}),item('sqm',1,10000,{detail:sqm([queue('wan','1:',8,2)])}),item('conntrack',1,10000,{detail:conntrack(120,100)})]);
 const ack=await send(batch);assert.ok(ack.items.every(x=>x.status==='stored'),JSON.stringify(ack));
 assert.deepEqual(await send(batch),ack);
 const rows=await q('select resolution,stream_id,sum(sample_count)::int n,sum(valid_status_count)::int valid,sum(gauge_count)::int gc,sum(secondary_count)::int sc,sum(gauge_sum)::float8 gs,sum(secondary_sum)::float8 ss from monitor_v2.metric_rollups where device_id=$1 group by resolution,stream_id order by resolution,stream_id',[d]);
 assert.equal(rows.length,25);
 for(const row of rows.filter(x=>x.stream_id===7))assert.deepEqual([row.n,row.valid,row.gc,row.sc,row.gs,row.ss],[3,1,1,2,-70,80]);
 const before=JSON.stringify(rows);
 assert.deepEqual(await send(batch),ack);
 assert.equal(JSON.stringify(await q('select resolution,stream_id,sum(sample_count)::int n,sum(valid_status_count)::int valid,sum(gauge_count)::int gc,sum(secondary_count)::int sc,sum(gauge_sum)::float8 gs,sum(secondary_sum)::float8 ss from monitor_v2.metric_rollups where device_id=$1 group by resolution,stream_id order by resolution,stream_id',[d])),before);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 const r=(await q("select monitor_v2.rollup_history($1,'wifi','hour',date_trunc('hour',now(),'UTC')-interval '1 hour',date_trunc('hour',now(),'UTC')+interval '1 hour') result",[d]))[0].result;
 assert.equal(r.rows.reduce((sum,x)=>sum+x.sample_count,0),3);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 await assert.rejects(q("select monitor_v2.rollup_history($1,'wifi','hour',date_trunc('hour',now(),'UTC')-interval '1 hour',date_trunc('hour',now(),'UTC')+interval '1 hour')",[d]),/device not owned/);
});

test('independent uplink policies inherit defaults, isolate revisions and preserve ledgers',async()=>{
 const d=uuid(),key=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'scoped policy fixture')",[d,owner]);
 await q("insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)",[d,key]);
 const edit=async(scope,revision,day,zone,quota,who=owner)=>(await q("select monitor_v2.set_billing_policy($1,$2,$3,$4,$5,$6,$7) result",[who,d,revision,day,zone,quota,scope]))[0].result;
 const read=async(scope,revision=null,reference=null)=>(await q("select monitor_v2.monthly_usage_summary($1,'billing_cycle',coalesce($2::timestamptz,clock_timestamp()),$3,$4) result",[d,reference,revision,scope]))[0].result;
 assert.equal((await edit('combined',0,8,'Asia/Kolkata',250)).revision,'1');
 let usb=await read('usbwan');
 assert.equal(usb.billing_start_day,8);assert.equal(usb.policy_scope,'combined');assert.equal(usb.quota_gb,null);
 assert.equal((await edit('usbwan',1,25,'America/New_York',75)).revision,'2');
 assert.equal((await edit('wan',1,15,'UTC',100)).revision,'3');
 assert.equal((await edit('combined',1,9,'Asia/Kolkata',300)).revision,'4');
 assert.equal((await edit('wan',3,15,'UTC',100)).revision,'3');
 assert.deepEqual([(await read('wan')).billing_start_day,(await read('wan')).quota_gb],[15,100]);
 assert.deepEqual([(await read('usbwan')).billing_start_day,(await read('usbwan')).timezone,(await read('usbwan')).quota_gb],[25,'America/New_York',75]);
 assert.equal((await read('combined')).billing_start_day,9);
 assert.equal((await read('usbwan',1)).billing_start_day,8);
 assert.equal((await read('usbwan',1)).quota_gb,null);
 assert.equal((await read('wan',0)).policy_revision,'0');
 await assert.rejects(read('wan',2),/unknown billing revision/);
 await assert.rejects(edit('wan',1,10,'UTC',null),/revision conflict/);
 await assert.rejects(edit('lan',4,10,'UTC',null),/invalid billing policy/);
 await assert.rejects(edit('usbwan',2,10,'UTC',null,other),/device not owned/);
 assert.equal((await q("select count(*)::int n from monitor_v2.billing_policies where device_id=$1",[d]))[0].n,4);
 assert.equal((await q("select count(*)::int n from monitor_v2.traffic_bucket_sets where device_id=$1",[d]))[0].n,0);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.equal((await read('usbwan')).policy_scope,'usbwan');
 await assert.rejects(edit('usbwan',2,10,'UTC',null),/permission denied/);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 await assert.rejects(read('usbwan'),/device not owned/);
});

test('daily usage history preserves scope, exact integers, gaps, DST, skipped local dates and RLS',async()=>{
 const d=uuid(),b=uuid();
 await q("insert into monitor_v2.devices values($1,$2,'daily fixture')",[d,owner]);
 // Fixture dates must remain inside the billing retention horizon for
 // the accounting assertions; use the relative fixture for that part.
 const current=(await q("select date_trunc('day',now(),'UTC')-interval '2 days' as start"))[0].start;
 const at=new Date(current).toISOString(),after=new Date(Date.parse(at)+10000).toISOString();
 const from=at.slice(0,10),to=new Date(Date.parse(at)+2*86400000).toISOString().slice(0,10);
 await q('select monitor_v2.account_traffic($1,$2,0,10000,$3,0,$4,$5,now())',[d,b,'18446744073709551615',at,after]);
 const read=async(a=from,z=to,zone='UTC',scope='combined')=>(await q('select monitor_v2.daily_usage_history($1,$2,$3,$4,$5) result',[d,a,z,zone,scope]))[0].result;
 const r=await read();
 assert.equal(r.rows.length,2);
 assert.equal(r.rows[0].totals.rx_bytes_exact,'18446744073709551615');
 assert.equal(r.rows[0].totals.tx_bytes_exact,'0');
 assert.equal(r.rows[1].totals.rx_bytes_exact,null);
 assert.equal(r.rows[1].totals.wall_coverage.rx_observed_wall_ms,'0');
 assert.equal('unallocated_all_retained' in r.rows[0].totals,false);
 assert.equal((await read(from,to,'UTC','wan')).rows[0].totals.rx_bytes_exact,null);
 const fall=(await read('2026-11-01','2026-11-02','America/New_York')).rows[0];
 assert.equal(Date.parse(fall.end_at)-Date.parse(fall.start_at),25*3600000);
 const spring=(await read('2026-03-08','2026-03-09','America/New_York')).rows[0];
 assert.equal(Date.parse(spring.end_at)-Date.parse(spring.start_at),23*3600000);
 const skipped=(await read('2011-12-30','2011-12-31','Pacific/Apia')).rows[0];
 assert.equal(skipped.totals,null);
 await assert.rejects(read('2026-01-01','2026-02-02'),/invalid daily usage range/);
 await assert.rejects(read(from,to,'Invalid/Zone'),/invalid daily usage range/);
 await assert.rejects(read(from,to,'UTC','lan'),/invalid daily usage range/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.equal((await read()).rows[0].totals.rx_bytes_exact,'18446744073709551615');
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 await assert.rejects(read(),/device not owned/);
 await db.exec('reset role;set role anon');
 await assert.rejects(read(),/permission denied/);
});

test('owner display names preserve identity, bound label storage, export and isolate owners',async()=>{
 const d=uuid(),otherDevice=uuid(),client='a'.repeat(32),hash=uuid().replaceAll('-','')+uuid().replaceAll('-',''),otherHash=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'Original'),($3,$4,'Other')",[d,owner,otherDevice,other]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2),($3,$4)',[d,hash,otherDevice,otherHash]);
 const rename=async(own,id,expected,name)=>(await q('select monitor_v2.rename_device($1,$2,$3,$4) result',[own,id,expected,name]))[0].result;
 const label=async(own,id,key,expected,name)=>(await q('select monitor_v2.set_client_name($1,$2,$3,$4,$5) result',[own,id,key,expected,name]))[0].result;
 assert.deepEqual(await rename(owner,d,'Original','  Home router  '),{device_id:d,name:'Home router'});
 assert.deepEqual(await rename(owner,d,'Original','Home router'),{device_id:d,name:'Home router'});
 await assert.rejects(rename(owner,d,'Original','Stale edit'),/device name changed/);
 await assert.rejects(rename(other,d,'Home router','Unauthorized'),/device not owned/);
 await assert.rejects(rename(owner,d,'Home router','   '),/invalid display name/);
 await assert.rejects(label(owner,d,'aa:bb:cc:dd:ee:ff',null,'Raw MAC'),/invalid client name/);
 await assert.rejects(label(other,d,client,null,'Unauthorized'),/device not owned/);
 assert.deepEqual(await label(owner,d,client,null,'Laptop'),{device_id:d,client_id:client,name:'Laptop'});
 assert.deepEqual(await label(owner,d,client,null,'Laptop'),{device_id:d,client_id:client,name:'Laptop'});
 await assert.rejects(label(owner,d,client,null,'Stale edit'),/client name changed/);
 await label(other,otherDevice,client,null,'Other laptop');
 await q("insert into monitor_v2.client_names select $1,lpad(to_hex(i),32,'0'),'fixture' from generate_series(1,255) i",[d]);
 await assert.rejects(label(owner,d,'b'.repeat(32),null,'Over cap'),/client name quota/);
 await label(owner,d,client,'Laptop','Updated');
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.equal((await q('select count(*)::int n from monitor_v2.client_names where device_id=$1',[d]))[0].n,256);
 assert.equal((await q("select name from monitor_v2.client_names where client_id=$1",[client]))[0].name,'Updated');
 await assert.rejects(q('update monitor_v2.client_names set name=\'Bypass\''),/permission denied/);
 await assert.rejects(rename(owner,d,'Home router','Bypass'),/permission denied/);
 const exported=(await q("select monitor_v2.device_export_page($1,'client_names',null,null,100) result",[d]))[0].result;
 assert.equal(exported.rows.length,100);assert.equal(exported.has_more,true);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 assert.equal((await q('select count(*)::int n from monitor_v2.client_names'))[0].n,1);
 await assert.rejects(q("select monitor_v2.device_export_page($1,'client_names',null,null,100)",[d]),/device not owned/);
 await db.exec('reset role;set role service_role');
 await label(owner,d,client,'Updated',null);
 await label(owner,d,'b'.repeat(32),null,'Replacement');
 const credential=(await q('select token_hash,credential_revision::text revision from monitor_v2.credentials where device_id=$1',[d]))[0];
 assert.deepEqual(credential,{token_hash:hash,revision:'1'});
 const intent=(await q('select monitor_v2.prepare_device_erase($1,$2) result',[owner,d]))[0].result;
 await q('select monitor_v2.confirm_device_erase($1,$2,$3,$4)',[owner,d,intent.challenge,intent.revision]);
 await db.exec('reset role');
 assert.equal((await q('select count(*)::int n from monitor_v2.client_names where device_id=$1',[d]))[0].n,0);
 assert.equal((await q('select count(*)::int n from monitor_v2.client_names where device_id=$1',[otherDevice]))[0].n,1);
});

test('owner overview reports bounded current-producer policy and cloud maintenance independently',async()=>{
 const d=uuid(),b=uuid(),p=uuid(),hash=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'overview fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,hash]);
 const batch=envelope([item('structural',1,10000,{detail:{kind:'cadence',revision:1,streams:{cpu:{publish_ms:240000,sample_ms:10000,points:24}}}}),cpu()],{device_id:d,boot_id:b,producer_id:p});
 // Structural wire records wrap the projection in payload.
 batch.items[0].detail={kind:'cadence',payload:{revision:1,streams:{cpu:{publish_ms:240000,sample_ms:10000,points:24}}}};
 batch.items.push(item('structural',2,10000,{detail:{kind:'timezone',payload:{zone:'Asia/Kolkata'}}}),
  item('pressure',1,10000,{status:'partial',detail:pressure(0,2.5)}),
  item('connectivity',1,10000,{detail:probe(true,true,0)}),
  item('sqm',1,10000,{status:'partial',detail:sqm([queue('wan','1:',8,2)])}),
  item('agent_health',1,10000,{status:'partial',detail:{queue_allocated_kb:16,queue_record_count:2,queue_oldest_age_ms:1000,adaptive_active:0,local_loss_count:0,skipped_slots:0,server_rejected_count:0}}));
 await register(batch,hash);assert.ok((await ingest(batch,hash)).items.every(i=>i.status==='stored'));
 await q("update monitor_v2.maintenance_cursor set last_run_at=now()-interval '6 minutes',gap_started_at=null,gap_detected_at=null");
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 const read=async()=>(await q('select monitor_v2.owner_overview($1) result',[d]))[0].result;
 // Six minutes is within the scheduler jitter allowance. The seven-minute
 // gap threshold must agree with the maintenance incident detector.
 assert.equal((await read()).maintenance.status,'current');
 await db.exec('reset role;set role service_role');
 await q("update monitor_v2.maintenance_cursor set last_run_at=now()-interval '8 minutes',gap_started_at=null,gap_detected_at=null");
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 const o=await read();assert.equal(o.maintenance.status,'delayed');assert.equal(o.heartbeat_ms,60000);
 assert.equal(o.cadence.streams.cpu.publish_ms,240000);assert.equal(o.live.summary.cpu.producer_key,o.live.active_producer_key);
 assert.equal(o.router_timezone.zone,'Asia/Kolkata');
 assert.equal(o.router_timezone.producer_key,o.live.active_producer_key);
 assert.equal(o.router_timezone.source_ms,10000);
 assert.equal(o.live.summary.cpu.interval_start_ms,0);
 assert.equal(o.live.summary.cpu.policy_revision,1);
 assert.deepEqual(o.live.summary.pressure.selective,{psi_some_avg10:0,psi_full_avg10:2.5});
 assert.deepEqual(o.live.summary.connectivity.selective,{ipv4_latency_ms:0,ipv4_reachable:true});
 assert.deepEqual(o.live.summary.sqm.selective,{cake_peak_delay_ms:8,cake_avg_delay_ms:2});
 assert.deepEqual(o.live.summary.agent_health.selective,{queue_allocated_kb:16,queue_record_count:2,queue_oldest_age_ms:1000,adaptive_active:false,local_loss_count:0,skipped_slots:0,server_rejected_count:0});
 await db.exec("set request.jwt.claim.sub='"+other+"'");await assert.rejects(read(),/device not owned/);
 await db.exec('reset role;set role anon');await assert.rejects(read(),/permission denied/);
 await db.exec('reset role;set role service_role');await register(envelope([],{device_id:d,boot_id:b,producer_id:uuid()}),hash);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 const next=await read();assert.equal(next.cadence,null);assert.equal(next.router_timezone,null);assert.equal(next.live.last_active_receipt_at,null);assert.equal(next.live.summary.agent_health.selective,null);
 assert.notEqual(next.live.active_producer_key,o.live.active_producer_key);
 // A new producer does not erase the source-correct old CPU evidence. SQL
 // retains its old producer identity and measured values, so current-vital
 // consumers MUST fence these by next.live.active_producer_key rather than
 // pretending the prior producer is actively reporting.
 assert.equal(next.live.summary.cpu.producer_key,o.live.active_producer_key);
 assert.notEqual(next.live.summary.cpu.producer_key,next.live.active_producer_key);
 assert.equal(next.live.summary.cpu.status,o.live.summary.cpu.status);
 assert.deepEqual(next.live.summary.cpu.values,o.live.summary.cpu.values);
});

test('cloud gap incidents retain measured gap, deduplicate and resolve without stale or revoked fanout',async()=>{
 const d=uuid(),b=uuid(),p=uuid(),hash=uuid().replaceAll('-','')+uuid().replaceAll('-','');
 await q("insert into monitor_v2.devices values($1,$2,'gap fixture')",[d,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[d,hash]);
 await register(envelope([],{device_id:d,boot_id:b,producer_id:p}),hash);
 await q("update monitor_v2.device_live set registered_at=now()-interval '1 hour' where device_id=$1",[d]);
 await q("update monitor_v2.maintenance_cursor set last_run_at=now()-interval '10 minutes',last_device=(select device_id from monitor_v2.credentials where device_id<$1 order by device_id desc limit 1),gap_started_at=null,gap_detected_at=null",[d]);
 const m=(await q('select monitor_v2.maintenance() result'))[0].result;
 assert.equal(m.device_id,d);
 const incidents=async()=>q("select opened_at,resolved_at,value from monitor_v2.alert_incidents where device_id=$1 and metric='cloud_gap'",[d]);
 let rows=await incidents();assert.equal(rows.length,1);assert.equal(rows[0].resolved_at,null);assert.ok(rows[0].value>=600);
 await q("select monitor_v2.maintain_cloud_gap($1,now()+interval '1 minute')",[d]);rows=await incidents();assert.equal(rows.length,1);assert.ok(rows[0].resolved_at);
 await q("select monitor_v2.maintain_cloud_gap($1,now()+interval '2 minutes')",[d]);assert.equal((await incidents()).length,1);
 await q("update monitor_v2.maintenance_cursor set gap_started_at=now()-interval '25 minutes',gap_detected_at=now()-interval '16 minutes'");
 await q('select monitor_v2.maintain_cloud_gap($1,now())',[d]);assert.equal((await incidents()).length,1);
 await q('update monitor_v2.credentials set revoked=true where device_id=$1',[d]);
 await q("update monitor_v2.maintenance_cursor set gap_started_at=now()-interval '7 minutes',gap_detected_at=now()");
 await q('select monitor_v2.maintain_cloud_gap($1,now())',[d]);assert.equal((await incidents()).length,1);
});
