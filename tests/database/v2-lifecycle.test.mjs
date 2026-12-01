import {test,before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const uuid=()=>crypto.randomUUID(),owner=uuid(),other=uuid();
let db;
const q=async(sql,params=[]) => (await db.query(sql,params)).rows;
const service=()=>db.exec('reset role;set role service_role');
const rpc=async(name,args)=>(await q('select monitor_v2.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') result',args))[0].result;
const prepare=(device,who=owner)=>rpc('prepare_device_erase',[who,device]);
const erase=(device,i,who=owner)=>rpc('confirm_device_erase',[who,device,i.challenge,i.revision]);
async function create(who=owner,id=uuid(),hash=uuid().replaceAll('-','').repeat(2)){
 await db.exec('reset role');
 await q("insert into monitor_v2.devices values($1,$2,'fixture')",[id,who]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[id,hash]);
 await service();return {id,hash};
}
async function populate({id,hash}){
 const boot=uuid(),producer=uuid(),batch_id=uuid(),now=new Date().toISOString();
 await rpc('register_producer',[hash,id,boot,producer,60000,true]);
 const batch={schema_version:2,device_id:id,boot_id:boot,producer_id:producer,batch_id,sent_uptime_ms:60000,items:[
  {stream:'cpu',seq:1,source_ms:10000,interval_start_ms:0,policy_revision:1,observed_at:null,status:'valid',values:{cpu_pct:30,load1:0.1},detail:{cores:[20,40]}},
  {stream:'traffic',seq:1,source_ms:10000,interval_start_ms:0,policy_revision:1,observed_at:now,status:'valid',values:{rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'}},
  {stream:'structural',seq:1,source_ms:10000,interval_start_ms:null,policy_revision:1,observed_at:null,status:'valid',detail:{kind:'timezone',payload:{zone:'UTC'}}}
 ]};
 const r=(await q('select monitor_v2.ingest($1,$2::jsonb) result',[hash,JSON.stringify(batch)]))[0].result;
 assert.ok(r.items.every(x=>x.status==='stored'),JSON.stringify(r));
 return batch;
}
before(async()=>{
 db=new PGlite();
 await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
 await q('insert into auth.users values($1),($2)',[owner,other]);
 for(const file of ['compact-runtime.sql','compact-billing.sql','compact-live.sql','compact-history.sql','compact-control.sql','compact-ingest.sql','compact-reclaim.sql'])await db.exec(readFileSync(new URL('../../v2/schema/'+file,import.meta.url),'utf8'));
});
beforeEach(service);
after(async()=>{await db?.close()});
test('owner-only generation-bound erase removes populated history atomically without affecting another owner',async()=>{
 const a=await create(),b=await create(other);
 const batch=await populate(a);await populate(b);
 const i=await prepare(a.id);
 assert.equal(i.device_id,a.id);assert.equal(i.revision,'1');
 await assert.rejects(prepare(a.id,other),/device not owned/);
 await assert.rejects(erase(a.id,i,other),/device not owned/);
 await assert.rejects(q('delete from monitor_v2.devices where id=$1',[a.id]),/permission denied/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 await assert.rejects(prepare(a.id),/permission denied/);
 await assert.rejects(erase(a.id,i),/permission denied/);
 await service();
 const pk=(await q('select id::text from monitor_v2.producers where device_id=$1',[a.id]))[0].id;
 const receipt=(await q('select id::text from monitor_v2.receipts where device_id=$1',[a.id]))[0].id;
 assert.deepEqual(await erase(a.id,i),{ok:true,device_id:a.id});
 await db.exec('reset role');
 for(const table of ['devices','credentials','boot_anchors','producers','receipts','batch_fences','structural_versions','traffic_intervals','device_live','collector_latest','structural_latest','registration_challenges','diagnostic_requests','metric_rollups','traffic_bucket_sets','traffic_boundary','traffic_unallocated','billing_policies','alert_rules','alert_incidents','notification_enabled','notification_outbox','device_erase_intents','retired_without_successor']){
  const column=table==='devices'?'id':'device_id';
  assert.equal((await q('select count(*)::int n from monitor_v2.'+table+' where '+column+'=$1',[a.id]))[0].n,0,table);
 }
 for(const table of ['observations','stream_watermarks'])assert.equal((await q('select count(*)::int n from monitor_v2.'+table+' where producer_key=$1',[pk]))[0].n,0,table);
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks where id=$1',[receipt]))[0].n,0);
 assert.equal((await q('select count(*)::int n from monitor_v2.devices where id=$1',[b.id]))[0].n,1);
 assert.equal((await q('select count(*)::int n from monitor_v2.receipts where device_id=$1',[b.id]))[0].n,1);
 await service();
 await assert.rejects(q('select monitor_v2.ingest($1,$2::jsonb)',[a.hash,JSON.stringify(batch)]),/invalid credential/);
 await assert.rejects(erase(a.id,i),/device not owned/);
 await create(owner,a.id,a.hash);
 await assert.rejects(erase(a.id,i),/confirmation changed or expired/);
 assert.equal((await q('select count(*)::int n from monitor_v2.devices where id=$1',[a.id]))[0].n,1);
});
test('replacement, expiry, credential change and wrong challenge fail closed',async()=>{
 const a=await create();
 const old=await prepare(a.id),fresh=await prepare(a.id);
 await assert.rejects(erase(a.id,old),/confirmation changed or expired/);
 await assert.rejects(erase(a.id,{...fresh,challenge:uuid()}),/confirmation changed or expired/);
 await rpc('change_credential_cas',[owner,a.id,'1',null]);
 await assert.rejects(erase(a.id,fresh),/confirmation changed or expired/);
 const valid=await prepare(a.id);
 assert.equal(valid.revision,'2');
 await db.exec('reset role');
 await q("update monitor_v2.device_erase_intents set expires_at=now()-interval '1 second' where device_id=$1",[a.id]);
 await service();
 await assert.rejects(erase(a.id,valid),/confirmation changed or expired/);
 assert.deepEqual(await erase(a.id,await prepare(a.id)),{ok:true,device_id:a.id});
});
test('deleting a linked successor preserves predecessor retirement and the other linked device',async()=>{
 const a=await create(),b=await create(),c=await create();
 await rpc('change_credential_cas',[owner,a.id,'1',null]);
 await rpc('change_credential_cas',[owner,b.id,'1',null]);
 await q('insert into monitor_v2.device_successors values($1,$2,1,now()),($2,$3,1,now())',[a.id,b.id,c.id]);
 assert.deepEqual(await erase(b.id,await prepare(b.id)),{ok:true,device_id:b.id});
 const status=await rpc('registration_status',[owner,a.id]);
 assert.equal(status.permanently_retired,true);assert.equal(status.successor_id,null);assert.equal(status.revoked,true);
 await assert.rejects(rpc('change_credential_cas',[owner,a.id,'2','f'.repeat(64)]),/retired device cannot reactivate/);
 await assert.rejects(rpc('create_successor',[owner,a.id,'2',uuid(),'f'.repeat(64)]),/retired device cannot reactivate/);
 assert.equal((await rpc('registration_status',[owner,c.id])).predecessor_id,null);
 assert.deepEqual(await rpc('check_credential',[c.hash,c.id]),{ok:true,protocol_version:2});
 assert.deepEqual(await erase(a.id,await prepare(a.id)),{ok:true,device_id:a.id});
 assert.deepEqual(await rpc('check_credential',[c.hash,c.id]),{ok:true,protocol_version:2});
});
test('deleting a predecessor does not erase its surviving successor',async()=>{
 const a=await create(),b=await create();
 await rpc('change_credential_cas',[owner,a.id,'1',null]);
 await q('insert into monitor_v2.device_successors values($1,$2,1,now())',[a.id,b.id]);
 assert.deepEqual(await erase(a.id,await prepare(a.id)),{ok:true,device_id:a.id});
 assert.equal((await rpc('registration_status',[owner,b.id])).predecessor_id,null);
 assert.deepEqual(await rpc('check_credential',[b.hash,b.id]),{ok:true,protocol_version:2});
});
