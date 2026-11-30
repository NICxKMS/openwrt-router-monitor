import {test,before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
let db;
const uuid=()=>crypto.randomUUID();
const owner=uuid(),other=uuid(),device=uuid(),otherDevice=uuid(),boot=uuid(),producer=uuid(),restart=uuid(),batch=uuid();
const q=async(sql,params=[]) => (await db.query(sql,params)).rows;
before(async()=>{
 db=new PGlite();
 await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
 await q('insert into auth.users values($1),($2)',[owner,other]);
 await db.exec(readFileSync(new URL('../../v2/schema/foundation.sql',import.meta.url),'utf8'));
 await q('insert into monitor_v2.devices values($1,$2,\'fixture\'),($3,$4,\'other fixture\')',[device,owner,otherDevice,other]);
 await q('insert into monitor_v2.producers(device_id,boot_id,producer_id) values($1,$2,$3),($1,$2,$4),($5,$2,$3)',[device,boot,producer,restart,otherDevice]);
 await q("insert into monitor_v2.receipts(device_id,boot_id,producer_id,batch_id,fingerprint,disposition) values($1,$2,$3,$4,decode(repeat('aa',32),'hex'),'{}')",[device,boot,producer,batch]);
 await q("insert into monitor_v2.observation_blocks values($1,$2,$3,$4,now(),now(),'[{\"stream\":\"wifi\",\"seq\":1}]')",[device,boot,producer,batch]);
});
beforeEach(async()=>{await db.exec('reset role')});
after(async()=>{await db?.close()});
const core=(stream,seq,generation=producer,id=device,block=null)=>q("insert into monitor_v2.sample_core(device_id,boot_id,producer_id,stream,seq,policy_revision,source_ms,interval_start_ms,effective_at,clock_quality,status,block_id) values($1,$2,$3,$4,$5,1,10000,0,now(),'estimated','valid',$6)",[id,boot,generation,stream,seq,block]);
test('independent streams and same-boot restarts cannot collide',async()=>{
 await core('cpu',1);await core('memory',1);await core('cpu',1,restart);
 await assert.rejects(core('cpu',1),/duplicate key/);
 assert.equal((await q('select count(*)::int n from monitor_v2.sample_core'))[0].n,3);
});
test('block association cannot cross device or producer',async()=>{
 await assert.rejects(core('cpu',2,producer,otherDevice,batch),/foreign key/);
 await assert.rejects(core('cpu',2,restart,device,batch),/foreign key/);
 await core('cpu',2,producer,device,batch);
 await q("insert into monitor_v2.collector_events(device_id,boot_id,producer_id,stream,seq,source_ms,policy_revision,effective_at,block_id,item_index) values($1,$2,$3,'wifi',1,30000,1,now(),$4,0)",[device,boot,producer,batch]);
 await assert.rejects(q('delete from monitor_v2.observation_blocks where batch_id=$1',[batch]),/foreign key/);
});
test('typed fields cannot be misattributed, and uint64 bytes remain exact',async()=>{
 await assert.rejects(q("update monitor_v2.sample_core set rx_bytes_delta=1 where stream='cpu'"),/check constraint/);
 await core('traffic',1);
 await q("update monitor_v2.sample_core set rx_bytes_delta=18446744073709551615,tx_bytes_delta=0 where stream='traffic'");
 assert.equal((await q("select rx_bytes_delta::text bytes from monitor_v2.sample_core where stream='traffic'"))[0].bytes,'18446744073709551615');
 await assert.rejects(q("update monitor_v2.sample_core set rx_bytes_delta=18446744073709551616 where stream='traffic'"),/check constraint/);
 await assert.rejects(q("update monitor_v2.sample_core set status='unavailable' where stream='traffic'"),/check constraint/);
});
test('owner can read only owned rows, no writes or receipt access; anonymous denied',async()=>{
 await core('cpu',1,producer,otherDevice);
 await db.exec("set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 assert.equal((await q('select count(*)::int n from monitor_v2.sample_core'))[0].n,5);
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks'))[0].n,1);
 await assert.rejects(q('delete from monitor_v2.sample_core'),/permission denied/);
 await assert.rejects(q('select * from monitor_v2.receipts'),/permission denied/);
 await db.exec("set request.jwt.claim.sub='"+other+"'");
 assert.equal((await q('select count(*)::int n from monitor_v2.sample_core'))[0].n,1);
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks'))[0].n,0);
 await db.exec('reset role;set role anon');
 await assert.rejects(q('select * from monitor_v2.sample_core'),/permission denied/);
});
test('service cannot mutate block and receipt persists after referenced rows expire',async()=>{
 await db.exec('set role service_role');
 await assert.rejects(q("update monitor_v2.observation_blocks set items='[]'"),/permission denied/);
 await q('delete from monitor_v2.collector_events where block_id=$1',[batch]);
 await q('delete from monitor_v2.sample_core where block_id=$1',[batch]);
 await q('delete from monitor_v2.observation_blocks where batch_id=$1',[batch]);
 assert.equal((await q('select count(*)::int n from monitor_v2.receipts where batch_id=$1',[batch]))[0].n,1);
});
