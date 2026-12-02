import {test,before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
let db;
const uuid=()=>crypto.randomUUID();
const owner=uuid(),other=uuid(),device=uuid(),boot=uuid(),producer=uuid(),restart=uuid(),token='a'.repeat(64);
const q=async(sql,params=[]) => (await db.query(sql,params)).rows;
const ingest=async(batch,credential=token)=>(await q('select monitor_v2.ingest($1,$2::jsonb) result',[credential,JSON.stringify(batch)]))[0].result;
const envelope=(items,extra={})=>({schema_version:2,device_id:device,boot_id:boot,producer_id:producer,batch_id:uuid(),sent_uptime_ms:60000,items,...extra});
const item=(stream,seq,source_ms,extra={})=>({stream,seq,source_ms,interval_start_ms:null,policy_revision:1,observed_at:null,status:'valid',...extra});
const cpu=(seq=1,src=10000)=>item('cpu',seq,src,{interval_start_ms:src-10000,values:{cpu_pct:30,load1:0.1},detail:{cores:[20,40]}});
const traffic=(seq,start,end,rx='18446744073709551615',tx='0')=>item('traffic',seq,end,{interval_start_ms:start,values:{rx_bytes_delta:rx,tx_bytes_delta:tx}});
const count=async table=>(await q('select count(*)::int n from monitor_v2.'+table))[0].n;
before(async()=>{
 db=new PGlite();
 await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
 await q('insert into auth.users values($1),($2)',[owner,other]);
 for(const file of ['foundation.sql','ingest.sql'])await db.exec(readFileSync(new URL('../../v2/schema/'+file,import.meta.url),'utf8'));
 await q("insert into monitor_v2.devices values($1,$2,'fixture')",[device,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[device,token]);
});
beforeEach(async()=>{await db.exec('reset role');await q('update monitor_v2.credentials set window_count=0');await db.exec('set role service_role')});
after(async()=>{await db?.close()});
test('atomic mixed stream ingestion, accepted-only blocks, exact replay',async()=>{
 const batch=envelope([cpu(),item('wifi',1,30000,{detail:{stations:[]}}),item('memory',1,10000,{values:{mem_total_kb:444272,mem_available_kb:120000}}),traffic(1,0,10000)]);
 const ack=await ingest(batch);
 assert.deepEqual(ack.items.map(x=>x.status),['stored','stored','stored','stored']);
 assert.deepEqual(await ingest(batch),ack);
 assert.equal(await count('sample_core'),3);
 assert.equal(await count('collector_events'),2);
 assert.equal(await count('observation_blocks'),1);
 const block=(await q('select items from monitor_v2.observation_blocks'))[0].items;
 assert.deepEqual(block.map(x=>x.stream),['cpu','wifi']);
 assert.equal((await q('select rx_bytes::text n from monitor_v2.traffic_intervals'))[0].n,'18446744073709551615');
 await assert.rejects(ingest({...batch,sent_uptime_ms:61000}),/changed batch replay/);
 const partial=await ingest(envelope([cpu(),item('wifi',2,60000,{detail:{stations:[]}})]));
 assert.deepEqual(partial.items.map(x=>x.status),['duplicate','stored']);
 assert.equal((await q('select items from monitor_v2.observation_blocks where batch_id=$1',[partial.batch_id]))[0].items.length,1);
});
test('same-boot producer restarts and delayed stream observations',async()=>{
 const reply=await ingest(envelope([cpu(),traffic(1,5000,15000),traffic(2,10000,20000),item('wifi',1,10000,{detail:{stations:[]}})],{producer_id:restart}));
 assert.deepEqual(reply.items.map(x=>x.status),['stored','rejected','stored','stored']);
 assert.equal(reply.items[1].reason,'traffic_overlap');
 assert.equal(await count('traffic_intervals'),2);
 // A delayed observation of a different family is not blocked by higher seq.
 const late=await ingest(envelope([item('wifi',0,5000,{detail:{stations:[]}})]));
 assert.equal(late.items[0].status,'stored');
});
test('changed item identity or malformed core row aborts all writes',async()=>{
 await ingest(envelope([cpu()]));
 const before=[await count('receipts'),await count('item_receipts'),await count('sample_core'),await count('traffic_intervals')];
 await assert.rejects(ingest(envelope([traffic(30,20000,30000),{...cpu(),values:{cpu_pct:60,load1:0.1}}])),/changed item replay/);
 await assert.rejects(ingest(envelope([traffic(31,20000,30000),item('memory',55,20000,{values:{mem_total_kb:10,mem_available_kb:20}})])),/check constraint/);
 assert.deepEqual([await count('receipts'),await count('item_receipts'),await count('sample_core'),await count('traffic_intervals')],before);
});
test('invalid credentials and non-service roles cannot ingest',async()=>{
 await assert.rejects(ingest(envelope([]),'b'.repeat(64)),/invalid credential/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 await assert.rejects(ingest(envelope([])),/permission denied/);
 await assert.rejects(q('select * from monitor_v2.item_receipts'),/permission denied/);
 assert.equal(await count('traffic_intervals'),2);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 assert.equal(await count('traffic_intervals'),0);
});
test('expired raw rows never reopen accepted identities; stale anchors reject new items',async()=>{
 await db.exec('reset role');
 await q("delete from monitor_v2.collector_events where stream='cpu' and producer_id=$1",[producer]);
 await q("delete from monitor_v2.sample_core where stream='cpu' and producer_id=$1",[producer]);
 await db.exec('set role service_role');
 assert.equal((await ingest(envelope([cpu()]))).items[0].status,'duplicate');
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


test('bounded retention removes only unreferenced blocks and closes pruned identities',async()=>{
 await db.exec('reset role');
 await db.exec(readFileSync(new URL('../../v2/schema/reclaim.sql',import.meta.url),'utf8'));
 const b=uuid(),g=uuid();
 const batch=envelope([cpu(100,10000),item('wifi',100,20000,{detail:{stations:[]}}),traffic(100,0,10000)],{boot_id:b,producer_id:g});
 await db.exec('set role service_role');
 const ack=await ingest(batch);
 assert.deepEqual(ack.items.map(x=>x.status),['stored','stored','stored']);
 const reclaim=async limit=>(await q('select monitor_v2.reclaim($1,$2) result',[device,limit]))[0].result;
 await db.exec('reset role');
 await q("update monitor_v2.sample_core set received_at=now()-interval '9 days' where boot_id=$1",[b]);
 await q("update monitor_v2.receipts set received_at=now()-interval '9 days' where boot_id=$1",[b]);
 await q("update monitor_v2.boot_anchors set estimated_boot_at=now()-interval '9 days' where boot_id=$1",[b]);
 // The Wi-Fi reference is still retained even when the core reference expires.
 await db.exec('set role service_role');
 const first=await reclaim(1);
 assert.equal(first.core,1);assert.equal(first.blocks,0);
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks where boot_id=$1',[b]))[0].n,1);
 await db.exec('reset role');
 await q("update monitor_v2.collector_events set received_at=now()-interval '9 days' where boot_id=$1",[b]);
 await db.exec('set role service_role');
 for(let i=0;i<8;i++)await reclaim(1);
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks where boot_id=$1',[b]))[0].n,0);
 assert.equal((await q('select count(*)::int n from monitor_v2.receipts where boot_id=$1',[b]))[0].n,0);
 assert.equal((await q('select count(*)::int n from monitor_v2.item_receipts where boot_id=$1',[b]))[0].n,0);
 assert.equal((await q('select count(*)::int n from monitor_v2.traffic_intervals where boot_id=$1',[b]))[0].n,1);
 // A changed timestamp cannot reopen a pruned identity.
 const changed=envelope([cpu(100,9*86400000)],{boot_id:b,producer_id:g,sent_uptime_ms:9*86400000});
 assert.equal((await ingest(changed)).items[0].reason,'pruned_identity');
});
