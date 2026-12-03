import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const uid=()=>crypto.randomUUID(),owner=uid(),other=uid(),device=uid(),foreign=uid(),boot=uid(),producer=uid(),token='a'.repeat(64);
let db;
const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
const actor=async(who=owner)=>db.exec("reset role;set role authenticated;set request.jwt.claim.sub='"+who+"'");
const page=async(section,after=null,snapshot=null,limit=100,id=device)=>(await q('select monitor_v2.device_export_page($1,$2,$3::jsonb,$4::jsonb,$5) result',[id,section,after===null?null:JSON.stringify(after),snapshot===null?null:JSON.stringify(snapshot),limit]))[0].result;
const sections=['device','producers','receipts','observations','detail_blocks','structures','live','latest_collectors','latest_structures','rollups','billing_buckets','billing_boundaries','billing_unallocated','billing_policies','alert_rules','alert_incidents','diagnostic_requests'];
before(async()=>{
 db=new PGlite();
 await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
 await q('insert into auth.users values($1),($2)',[owner,other]);
 for(const file of ['compact-runtime.sql','compact-billing.sql','compact-live.sql','compact-history.sql','compact-control.sql','compact-ingest.sql','compact-reclaim.sql'])await db.exec(readFileSync(new URL('../../v2/schema/'+file,import.meta.url),'utf8'));
 await q("insert into monitor_v2.devices values($1,$2,'fixture'),($3,$4,'foreign')",[device,owner,foreign,other]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2),($3,$4)',[device,token,foreign,'b'.repeat(64)]);
 await db.exec('set role service_role');
 await q('select monitor_v2.register_producer($1,$2,$3,$4,$5,true)',[token,device,boot,producer,60000]);
 const batch={schema_version:2,device_id:device,boot_id:boot,producer_id:producer,batch_id:uid(),sent_uptime_ms:60000,items:[
  {stream:'cpu',seq:1,source_ms:10000,interval_start_ms:0,policy_revision:1,observed_at:null,status:'valid',values:{cpu_pct:30,load1:0.1},detail:{cores:[20,40]}},
  {stream:'traffic',seq:1,source_ms:10000,interval_start_ms:0,policy_revision:1,observed_at:null,status:'valid',values:{rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'}},
  {stream:'structural',seq:1,source_ms:10000,interval_start_ms:null,policy_revision:1,observed_at:null,status:'valid',detail:{kind:'timezone',payload:{zone:'UTC'}}}
 ]};
 const r=(await q('select monitor_v2.ingest($1,$2::jsonb) result',[token,JSON.stringify(batch)]))[0].result;
 assert.ok(r.items.every(x=>x.status==='stored'),JSON.stringify(r));
 await q("select monitor_v2.set_billing_policy($1,$2,1,8,'UTC',null)",[owner,device]);
 await q("select monitor_v2.set_billing_policy($1,$2,2,25,'UTC',75,'usbwan')",[owner,device]);
 await actor();
});
after(async()=>{await db?.close()});
test('each allowlisted section can be read under actual owner grants, no hidden keys or foreign device',async()=>{
 let snapshot=null;
 for(const section of sections){
  const r=await page(section,null,snapshot);
  assert.equal(r.reset_required,false,section);
  assert.equal(r.device_id,device,section);assert.equal(r.section,section);
  if(snapshot)assert.deepEqual(r.snapshot,snapshot);else snapshot=r.snapshot;
  assert.equal(r.has_more,false,section);
  for(const row of r.rows){
   assert.equal(Object.hasOwn(row,'fingerprint'),false,section);
   assert.equal(Object.hasOwn(row,'token_hash'),false,section);
   assert.equal(Object.hasOwn(row,'disposition'),false,section);
   if(Object.hasOwn(row,'device_id'))assert.equal(row.device_id,device,section);
   for(const v of Object.values(row))assert.notEqual(typeof v,'number',section+' top-level SQL numerics must be text');
  }
 }
 assert.equal((await page('device')).rows[0].name,'fixture');
 await assert.rejects(page('device',null,null,100,foreign),/device not owned/);
 await assert.rejects(page('credentials'),/invalid export section/);
 await assert.rejects(page('observations;select 1'),/invalid export section/);
 await assert.rejects(page('observations',null,null,101),/invalid export request/);
 await actor(other);
 await assert.rejects(page('observations'),/device not owned/);
 assert.deepEqual((await page('device',null,null,100,foreign)).snapshot,{unregistered:true});
 await db.exec('reset role;set role service_role');
 await assert.rejects(page('device'),/permission denied/);
 await db.exec('reset role;set role anon');
 await assert.rejects(page('device'),/permission denied/);
 await actor();
});
test('typed exact cursors enumerate raw identities and uint64 totals with no duplication',async()=>{
 const first=await page('observations',null,null,1);
 assert.equal(first.rows.length,1);assert.equal(first.has_more,true);assert.ok(first.next.every(x=>typeof x==='string'));
 const second=await page('observations',first.next,first.snapshot,1);
 assert.equal(second.rows.length,1);assert.equal(second.has_more,true);
 const third=await page('observations',second.next,first.snapshot,1);
 assert.equal(third.has_more,false);assert.equal(third.next,null);
 const rows=[...first.rows,...second.rows,...third.rows];
 assert.deepEqual(rows.map(x=>x.stream_id),['1','3','18']);
 assert.equal(rows[1].rx_bytes_delta,'18446744073709551615');assert.equal(rows[1].tx_bytes_delta,'0');
 const sums=await page('billing_unallocated');
 assert.ok(sums.rows.some(x=>x.rx_bytes==='18446744073709551615'&&x.tx_bytes==='0'));
 await assert.rejects(page('observations',['1'],first.snapshot),/invalid export cursor/);
 await assert.rejects(page('observations',[1,'1','1'],first.snapshot),/invalid export cursor/);
 await assert.rejects(page('observations',first.next,null),/invalid export request/);
});
test('telemetry and retention changes invalidate continuation, never return mixed rows',async()=>{
 const first=await page('observations',null,null,1);
 await db.exec('reset role');
 await q('update monitor_v2.device_live set retention_epoch=retention_epoch+1 where device_id=$1',[device]);
 await actor();
 const reset=await page('observations',first.next,first.snapshot,1);
 assert.equal(reset.reset_required,true);assert.equal(Object.hasOwn(reset,'rows'),false);
 const again=await page('observations',null,null,1);
 await db.exec('reset role');
 await q('update monitor_v2.device_live set state_revision=state_revision+1 where device_id=$1',[device]);
 await actor();
 assert.equal((await page('rollups',null,again.snapshot)).reset_required,true);
});

test('exports all scoped billing revisions with unique continuation cursors',async()=>{
 await actor();
 let cursor=null,snapshot=null,rows=[];
 do{
  const result=await page('billing_policies',cursor,snapshot,1);
  assert.equal(result.reset_required,false);
  rows.push(...result.rows);
  snapshot=result.snapshot;
  cursor=result.has_more?result.next:null;
  if(result.has_more)assert.ok(cursor);
 }while(cursor);
 assert.deepEqual(rows.map(row=>[String(row.revision),row.scope,row.start_day,row.quota_gb]),[['1','combined','1',null],['2','combined','8',null],['3','usbwan','25','75']]);
});
