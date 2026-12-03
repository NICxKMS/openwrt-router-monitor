import {test,before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const uuid=()=>crypto.randomUUID(),owner=uuid(),other=uuid();
let db;
const q=async(sql,params=[]) => (await db.query(sql,params)).rows;
const service=()=>db.exec('reset role;set role service_role');
const rpc=async(name,args)=>(await q('select monitor_v2.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') result',args))[0].result;
const prepare=(device,who=owner)=>rpc('prepare_history_erase',[who,device]);
const erase=(device,i,who=owner)=>rpc('confirm_history_erase',[who,device,i.challenge,i.revision]);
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

const rows=async(table,device)=>q('select * from monitor_v2.'+table+' where device_id=$1',[device]);
const ingest=async(a,batch)=>(await q('select monitor_v2.ingest($1,$2::jsonb) result',[a.hash,JSON.stringify(batch)]))[0].result;
test('history erase preserves exact ledger, identity, receipt and floors; retries never erase later uploads',async()=>{
 const a=await create(),b=await create(other);
 const batch=await populate(a);await populate(b);
 const ack=await ingest(a,batch);
 const before={};
 for(const table of ['credentials','producers','boot_anchors','receipts','traffic_intervals','traffic_bucket_sets','traffic_boundary','traffic_unallocated','billing_policies','alert_rules','alert_incidents','notification_enabled','notification_outbox','batch_fences'])before[table]=await rows(table,a.id);
 const live=(await rows('device_live',a.id))[0];
 const i=await prepare(a.id);
 assert.equal(i.scope,'history');
 await assert.rejects(prepare(a.id,other),/device not owned/);
 await assert.rejects(erase(a.id,i,other),/device not owned/);
 await assert.rejects(rpc('confirm_device_erase',[owner,a.id,i.challenge,i.revision]),/confirmation changed or expired/);
 await db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+owner+"'");
 await assert.rejects(prepare(a.id),/permission denied/);
 await assert.rejects(erase(a.id,i),/permission denied/);
 await service();
 const result=await erase(a.id,i);
 assert.deepEqual(result,{ok:true,device_id:a.id,scope:'history',retention_epoch:String(BigInt(live.retention_epoch)+1n)});
 for(const [table,snapshot] of Object.entries(before))assert.deepEqual(await rows(table,a.id),snapshot,table);
 for(const table of ['collector_latest','structural_latest','structural_versions','metric_rollups','diagnostic_requests'])assert.equal((await rows(table,a.id)).length,0,table);
 const pk=before.producers[0].id;
 assert.equal((await q('select count(*)::int n from monitor_v2.observations where producer_key=$1',[pk]))[0].n,0);
 assert.equal((await q('select count(*)::int n from monitor_v2.observation_blocks b join monitor_v2.receipts r using(id) where r.device_id=$1',[a.id]))[0].n,0);
 assert.equal((await rows('receipts',b.id)).length,1);
 const next=(await rows('device_live',a.id))[0];
 assert.equal(next.active_producer_key,live.active_producer_key);
 assert.equal(next.commit_revision,live.commit_revision);
 assert.deepEqual(next.summary,{});
 assert.deepEqual(await ingest(a,batch),ack);
 const rebatch={...batch,batch_id:uuid()};
 assert.ok((await ingest(a,rebatch)).items.every(x=>x.reason==='pruned_identity'));
 const newer={...batch,batch_id:uuid(),items:[{...batch.items[0],seq:2,source_ms:20000,interval_start_ms:10000}]};
 assert.equal((await ingest(a,newer)).items[0].status,'stored');
 await q("update monitor_v2.device_erase_intents set expires_at=now()-interval '1 second' where device_id=$1",[a.id]);
 assert.deepEqual(await erase(a.id,i),result);
 assert.equal((await q('select count(*)::int n from monitor_v2.observations where producer_key=$1',[pk]))[0].n,1);
 assert.equal(String((await rows('device_live',a.id))[0].retention_epoch),result.retention_epoch);
});
test('history and whole-device challenges cannot cross scopes; stale and rotated attempts fail closed',async()=>{
 const a=await create();await populate(a);
 const old=await prepare(a.id);
 const full=await rpc('prepare_device_erase',[owner,a.id]);
 await assert.rejects(erase(a.id,old),/confirmation changed or expired/);
 await assert.rejects(erase(a.id,full),/confirmation changed or expired/);
 const fresh=await prepare(a.id);
 await q("update monitor_v2.device_erase_intents set expires_at=now()-interval '1 second' where device_id=$1",[a.id]);
 await assert.rejects(erase(a.id,fresh),/confirmation changed or expired/);
 const next=await prepare(a.id);
 await rpc('change_credential_cas',[owner,a.id,'1',null]);
 await assert.rejects(erase(a.id,next),/confirmation changed or expired/);
 assert.equal((await rows('receipts',a.id)).length,1);
 assert.equal((await rows('collector_latest',a.id)).length,2);
 const unregistered=await create();await assert.rejects(prepare(unregistered.id),/no registered history/);
});
