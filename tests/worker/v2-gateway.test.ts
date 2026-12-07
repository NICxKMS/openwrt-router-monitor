import {describe,it,expect,vi} from 'vitest';
import {gzipSync} from 'node:zlib';
import {createApp} from '../../apps/worker/src/app';
import {sha256} from '../../apps/worker/src/security';
import type {Fetcher} from '../../apps/worker/src/db';

const env={SUPABASE_URL:'https://whpnjrdsksgmtzgvaepx.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_fixture',APP_ORIGIN:'https://router.nicx.me'};
const token='nxd_'+'a'.repeat(64);
const device='00000000-0000-4000-8000-000000000001',boot='00000000-0000-4000-8000-000000000002',producer='00000000-0000-4000-8000-000000000003',batchId='00000000-0000-4000-8000-000000000004';
const batch={schema_version:2,device_id:device,boot_id:boot,producer_id:producer,batch_id:batchId,sent_uptime_ms:60000,items:[
 {stream:'traffic',seq:1,source_ms:10000,interval_start_ms:0,policy_revision:1,observed_at:null,status:'valid',values:{rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'}},
 {stream:'logs',seq:1,source_ms:30000,interval_start_ms:null,policy_revision:1,observed_at:null,status:'valid',detail:{severity:5,service:'kernel',message:'client aa:bb:cc:dd:ee:ff password=private-value'}},
]};
const receipt={schema_version:2,device_id:device,batch_id:batchId,items:[{stream:'traffic',seq:1,status:'stored'},{stream:'logs',seq:1,status:'stored'}]};
function request(path:string,body:unknown,auth=token,gzip=false){
 const json=JSON.stringify(body);
 return new Request('https://router.nicx.me/api/v2/'+path,{method:'POST',headers:{'Content-Type':gzip?'application/gzip':'application/json',Authorization:'Bearer '+auth},body:gzip?new Uint8Array(gzipSync(json)):json});
}
describe('selected V2 gateway',()=>{
 it('rejects every legacy API method without reaching the backend',async()=>{
  const f=vi.fn<Fetcher>(),app=createApp(f);
  for(const [method,path] of [['GET','health'],['POST','telemetry'],['POST','devices/enroll'],['GET','device/config'],
   ['POST','enrollment'],['PATCH','devices/'+device],['DELETE','devices/'+device],['GET','usage'],
   ['POST','devices/'+device+'/diagnostics/'+batchId+'/archive'],['OPTIONS','telemetry']]){
   const res=await app.fetch(new Request('https://router.nicx.me/api/v1/'+path,{method,headers:{Origin:env.APP_ORIGIN,Authorization:'Bearer '+token}}),env);
   expect(res.status).toBe(404);expect(await res.json()).toEqual({error:'not_found'});expect(res.headers.get('Cache-Control')).toBe('no-store');
  }
  expect(f).not.toHaveBeenCalled();
 });
 it('reports minimal V2 health without backend access and rejects anonymous credential check',async()=>{
  const f=vi.fn<Fetcher>(),app=createApp(f);
  const base='https://router.nicx.me/api/v2/';
  const get=(origin?:string,url=base+'health')=>new Request(url,{headers:origin?{Origin:origin}:{}});
  const enabled=await app.fetch(get(env.APP_ORIGIN),env);
  expect(enabled.status).toBe(200);expect(await enabled.json()).toEqual({ok:true,schema_version:2});
  expect(enabled.headers.get('Cache-Control')).toBe('no-store');
  expect(enabled.headers.get('Access-Control-Allow-Origin')).toBe(env.APP_ORIGIN);
  expect((await app.fetch(get('https://foreign.invalid'),env)).status).toBe(403);
  expect((await app.fetch(get(undefined,'http://router.nicx.me/api/v2/health'),env)).status).toBe(400);
  const preview={...env,APP_ORIGIN:'https://beta.router.nicx.me',SUPABASE_URL:'https://bjpyiselwmzxfdnnubgo.supabase.co',PREVIEW_FALLBACK_ORIGIN:'https://beta-nicx-router-monitor.nicx.workers.dev'};
  for(const origin of [preview.APP_ORIGIN,preview.PREVIEW_FALLBACK_ORIGIN]){
   const r=await app.fetch(get(origin,preview.APP_ORIGIN+'/api/v2/health'),preview);
   expect(r.status).toBe(200);expect(r.headers.get('Access-Control-Allow-Origin')).toBe(origin);
   expect(await r.json()).toEqual({ok:true,schema_version:2});
  }
  expect((await app.fetch(get(env.APP_ORIGIN,preview.APP_ORIGIN+'/api/v2/health'),preview)).status).toBe(403);
  const noAuth=await app.fetch(new Request(base+'credential-check',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}),env);
  expect(noAuth.status).toBe(401);expect(noAuth.headers.get('Cache-Control')).toBe('no-store');
  expect(f).not.toHaveBeenCalled();
 });
 it('registers with scoped schema headers and never passes the raw token',async()=>{
  const f=vi.fn<Fetcher>(async(url,init)=>{
   expect(String(url)).toBe(env.SUPABASE_URL+'/rest/v1/rpc/confirm_registration');
   const h=new Headers(init?.headers);
   expect(h.get('Content-Profile')).toBe('monitor_v2');
   expect(h.get('Accept-Profile')).toBe('monitor_v2');
   expect(h.get('Authorization')).toBeNull();
   expect(h.get('apikey')).toBe(env.SUPABASE_SECRET_KEY);
   expect(init?.redirect).toBe('manual');
   expect(JSON.parse(String(init?.body))).toEqual({p_token_hash:await sha256(token),p_device:device,p_boot:boot,p_producer:producer,p_uptime_ms:60000,p_challenge:batchId});
   return Response.json({active:true,producer_key:'123'});
  });
  const r=await createApp(f).fetch(request('register',{schema_version:2,device_id:device,boot_id:boot,producer_id:producer,uptime_ms:60000,challenge:batchId}),env);
  expect(r.status).toBe(200);expect(await r.json()).toEqual({schema_version:2,active:true,producer_key:'123'});
 });
 it.each([
  ['registration daily quota','registration_daily_quota'],
  ['registration identity quota','registration_identity_quota'],
  ['registration storage budget unavailable','registration_storage_unavailable'],
  ['registration storage budget hard limit','registration_storage_limit'],
 ])('returns bounded registration failure reason %s',async(message,error)=>{
  const r=await createApp(async()=>Response.json({code:'P0001',message},{status:400})).fetch(request('register',{schema_version:2,device_id:device,boot_id:boot,producer_id:producer,uptime_ms:60000,challenge:batchId}),env);
  expect(r.status).toBe(429);expect(await r.json()).toEqual({error});
 });
 it('exposes on-demand allocation only to the configured admin, not as provider billing',async()=>{
  const owner=crypto.randomUUID(),ts='2026-12-02T00:00:00Z';
  const status={database_bytes:'9007199254740993',v2_allocated_bytes:'153532083',
   allocation_measured_at:ts,observed_at:ts,last_maintenance_at:ts,provider_usage_available:false};
  let result:unknown=status;
  const f=vi.fn<Fetcher>(async(url,init)=>{
   if(String(url).endsWith('/auth/v1/user'))return Response.json({id:owner});
   expect(String(url)).toMatch(/resource_usage$/);
   expect(new Headers(init?.headers).get('Content-Profile')).toBe('monitor_v2');
   expect(JSON.parse(String(init?.body))).toEqual({});
   return Response.json(result);
  });
  const app=createApp(f),url='https://router.nicx.me/api/v2/usage';
  const get=(auth='fixture.owner.session.jwt')=>new Request(url,{headers:{Authorization:'Bearer '+auth}});
  expect((await app.fetch(get(token),env)).status).toBe(401);expect(f).not.toHaveBeenCalled();
  expect((await app.fetch(get(),env)).status).toBe(403);expect(f).toHaveBeenCalledTimes(1);
  expect((await app.fetch(get(),{...env,ADMIN_USER_ID:crypto.randomUUID()})).status).toBe(403);expect(f).toHaveBeenCalledTimes(2);
  const admin={...env,ADMIN_USER_ID:owner};
  const r=await app.fetch(get(),admin);expect(r.status).toBe(200);expect(await r.json()).toEqual(status);
  expect(f).toHaveBeenCalledTimes(4);
  result={...status,v2_allocated_bytes:null,allocation_measured_at:null,last_maintenance_at:null};
  expect((await app.fetch(get(),admin)).status).toBe(200);
  for(const invalid of [{...status,database_bytes:123},{...status,provider_usage_available:true},{...status,allocation_measured_at:null},{...status,unexpected:'private'}]){
   result=invalid;expect((await app.fetch(get(),admin)).status).toBe(503);
  }
 });
 it('rejects malformed exact decimal revisions and backend counters without throwing',async()=>{
  const owner=crypto.randomUUID(),auth='fixture.owner.session.jwt',ts='2026-12-02T00:00:00Z';
  const invalid=['abc','1.5','1e2','', '00','01','-1','+1',' 1','1 ','9223372036854775808','9'.repeat(3000)];
  let value:unknown='1';
  const f=vi.fn<Fetcher>(async(url,init)=>{
   const path=new URL(String(url)).pathname;
   if(path.endsWith('/auth/v1/user'))return Response.json({id:owner});
   if(path.endsWith('/credential_status'))return Response.json({revision:value,revoked:false});
   if(path.endsWith('/change_credential_cas')){
    const body=JSON.parse(String(init?.body));
    expect(body.p_expected).toBe('9007199254740993');
    return Response.json({ok:true,revision:value});
   }
   if(path.endsWith('/resource_usage'))return Response.json({database_bytes:value,v2_allocated_bytes:value,
    allocation_measured_at:ts,observed_at:ts,last_maintenance_at:ts,provider_usage_available:false});
   if(path.endsWith('/notification_status'))return Response.json({device_id:device,enabled:false,revoked:false,suppressed_count:value,
    observed_at:ts,retained_limit:256,retained:0,pending:0,leased:0,provider_accepted:0,failed_or_unconfirmed:0});
   throw new Error('unexpected fixture RPC');
  });
  const app=createApp(f),admin={...env,ADMIN_USER_ID:owner};
  const get=(path:string)=>app.fetch(new Request('https://router.nicx.me/api/v2/'+path,{headers:{Authorization:'Bearer '+auth}}),admin);
  const prefix='devices/'+device+'/';
  const rotate=(expected_revision:unknown)=>app.fetch(request(prefix+'rotate',{expected_revision,credential_hash:'b'.repeat(64)},auth),admin);
  for(const bad of [...invalid,'0',123,null]){
   f.mockClear();
   const response=await rotate(bad);
   expect(response.status).toBe(400);expect(await response.json()).toEqual({error:'validation_failed'});
   expect(f).toHaveBeenCalledTimes(1);expect(String(f.mock.calls[0][0])).toMatch(/auth\/v1\/user$/);
  }
  for(const bad of [...invalid,123,null]){
   value=bad;
   for(const path of [prefix+'credential-status','usage',prefix+'notifications']){
    f.mockClear();const response=await get(path);
    expect(response.status).toBe(503);expect(await response.json()).toEqual({error:'invalid_backend_response'});
    expect(f).toHaveBeenCalledTimes(2);
   }
  }
  value='0';expect((await get(prefix+'credential-status')).status).toBe(503);
  for(const path of ['usage',prefix+'notifications'])expect((await get(path)).status).toBe(200);
  for(const valid of ['9007199254740993','9223372036854775807']){
   value=valid;
   for(const [path,field] of [[prefix+'credential-status','revision'],['usage','database_bytes'],[prefix+'notifications','suppressed_count']]){
    const response=await get(path);expect(response.status).toBe(200);expect((await response.json())[field]).toBe(valid);
   }
  }
  value='9007199254740994';const good=await rotate('9007199254740993');
  expect(good.status).toBe(200);expect(await good.json()).toEqual({ok:true,revision:value});
  value='abc';const malformed=await rotate('9007199254740993');
  expect(malformed.status).toBe(503);expect(await malformed.json()).toEqual({error:'invalid_backend_response'});
 });
 it('exposes registration capacity only through an authenticated owner RPC',async()=>{
  const owner=crypto.randomUUID(),status={daily_used:64,daily_limit:64,lifetime_used:32768,lifetime_limit:32768,next_day_at:'2026-12-02T00:00:00Z',storage_status:'hard_limit',revoked:false};
  const f:Fetcher=async(url,init)=>{
   if(String(url).endsWith('/auth/v1/user'))return Response.json({id:owner});
   expect(String(url)).toMatch(/\/rpc\/registration_status$/);
   expect(JSON.parse(String(init?.body))).toEqual({p_owner:owner,p_device:device});
   return Response.json(status);
  };
  const app=createApp(f);
  const url='https://router.nicx.me/api/v2/devices/'+device+'/registration-status';
  expect((await app.fetch(new Request(url,{headers:{Authorization:'Bearer '+token}}),env)).status).toBe(401);
  const r=await app.fetch(new Request(url,{headers:{Authorization:'Bearer fixture.owner.session.jwt'}}),env);
  expect(r.status).toBe(200);expect(await r.json()).toEqual(status);
 });
 it('requires an owner session and confirms the exact successor identity',async()=>{
  const owner=crypto.randomUUID(),body={expected_revision:'2',successor_id:boot,credential_hash:'b'.repeat(64)},auth='fixture.owner.session.jwt';
  let wrong=false;
  const f=vi.fn<Fetcher>(async(url,init)=>{
   if(String(url).endsWith('/auth/v1/user'))return Response.json({id:owner});
   expect(String(url)).toMatch(/create_successor$/);
   expect(JSON.parse(String(init?.body))).toEqual({p_owner:owner,p_device:device,p_expected:'2',p_successor:boot,p_hash:body.credential_hash});
   return Response.json({ok:true,predecessor_id:device,successor_id:wrong?producer:boot});
  });
  const app=createApp(f),path='devices/'+device+'/successor';
  expect((await app.fetch(request(path,body),env)).status).toBe(401);expect(f).not.toHaveBeenCalled();
  expect((await app.fetch(request(path,{...body,successor_id:device},auth),env)).status).toBe(400);
  const r=await app.fetch(request(path,body,auth),env);expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ok:true,predecessor_id:device,successor_id:boot});
  wrong=true;expect((await app.fetch(request(path,body,auth),env)).status).toBe(503);
 });
 it('uses identical sanitized RPC input for JSON and gzip, preserving exact counter strings',async()=>{
  const inputs:unknown[]=[];
  const f=vi.fn<Fetcher>(async(url,init)=>{
   expect(String(url)).toMatch(/\/rpc\/ingest$/);
   const p=JSON.parse(String(init?.body));inputs.push(p);
   expect(p.p_batch.items[0].values.rx_bytes_delta).toBe('18446744073709551615');
   expect(p.p_batch.items[1].detail).toEqual({severity:5,service:'kernel',message:'client [mac] password=[redacted]'});
   expect(p.p_token_hash).toBe(await sha256(token));
   return Response.json(receipt);
  });
  const app=createApp(f);
  for(const gzip of [false,true]){
   const r=await app.fetch(request('telemetry',batch,token,gzip),env);
   expect(r.status).toBe(200);expect(await r.json()).toEqual(receipt);
  }
  expect(inputs[0]).toEqual(inputs[1]);
 });
 it('returns a mutable diagnostic hint outside the verified immutable receipt in one RPC',async()=>{
  let pending=false;
  const f=vi.fn<Fetcher>(async(url)=>{
   expect(String(url)).toMatch(/\/rpc\/ingest_with_diagnostic_hint$/);
   return Response.json({receipt,diagnostic_pending:pending});
  });
  const app=createApp(f);
  for(const state of [false,true]){
   pending=state;
   const req=request('telemetry',batch);req.headers.set('X-Nicx-Diagnostics','1');
   const res=await app.fetch(req,env);
   expect(res.status).toBe(200);
   expect(await res.json()).toEqual(receipt);
   expect(res.headers.get('X-Nicx-Diagnostic-Pending')).toBe(state?'1':'0');
  }
  expect(f).toHaveBeenCalledTimes(2);
  const req=request('telemetry',batch);req.headers.set('X-Nicx-Diagnostics','1');
  const bad=await createApp(async()=>Response.json({receipt:{...receipt,batch_id:boot},diagnostic_pending:true})).fetch(req,env);
  expect(bad.status).toBe(503);expect(bad.headers.has('X-Nicx-Diagnostic-Pending')).toBe(false);
 });
 it('rejects invalid identities, mismatched schema, and compressed expansion beyond bounds',async()=>{
  const f=vi.fn<Fetcher>();const app=createApp(f);
  expect((await app.fetch(request('telemetry',batch,'invalid'),env)).status).toBe(401);
  expect((await app.fetch(request('telemetry',{...batch,schema_version:1}),env)).status).toBe(400);
  expect((await app.fetch(request('telemetry',{...batch,items:[batch.items[0],batch.items[0]]}),env)).status).toBe(400);
  expect((await app.fetch(request('telemetry',{...batch,oversize:'x'.repeat(100000)},token,true),env)).status).toBe(413);
  expect(f).not.toHaveBeenCalled();
 });
 it.each([
  {...receipt,batch_id:boot},
  {...receipt,device_id:boot},
  {...receipt,items:[receipt.items[0],receipt.items[0]]},
  {...receipt,items:[]},
  {...receipt,items:[receipt.items[0],{...receipt.items[1],status:'rejected'}]},
 ])('does not acknowledge mismatched or incomplete database receipts',async bad=>{
  const r=await createApp(async()=>Response.json(bad)).fetch(request('telemetry',batch),env);
  expect(r.status).toBe(503);expect(await r.json()).toEqual({error:'invalid_backend_response'});
 });
 it('preserves exact rejected-item disposition rather than claiming whole batch failed',async()=>{
  const mixed={...receipt,items:[{...receipt.items[0],status:'rejected',reason:'traffic_overlap'},receipt.items[1]]};
  const r=await createApp(async()=>Response.json(mixed)).fetch(request('telemetry',batch),env);
  expect(r.status).toBe(200);expect(await r.json()).toEqual(mixed);
 });
 it('reports missing RPC as retryable and never falls back to V1',async()=>{
  const f=vi.fn<Fetcher>(async()=>Response.json({code:'PGRST202',message:'missing function'},{status:404}));
  const r=await createApp(f).fetch(request('telemetry',batch),env);
  expect(r.status).toBe(503);expect(r.headers.get('Retry-After')).toBe('30');
  expect(f).toHaveBeenCalledTimes(1);
 });
});

it('runs the actual gateway against the isolated SQL transaction, including lost-ack replay',async()=>{
 const {PGlite}=await import('@electric-sql/pglite');
 const {selectedV2,selectedSql}=await import('../database/fixture-lineage.mjs');
 const db=new PGlite();
 const owner='00000000-0000-4000-8000-000000000099';
 const q=async(sql:string,params:unknown[]=[]) => (await db.query(sql,params)).rows as Record<string,unknown>[];
 let loseAck=false;
 try{
  await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
  for(const name of selectedV2)
   await db.exec(selectedSql(name));
  await q('insert into auth.users values($1)',[owner]);
  await q("insert into monitor_v2.devices values($1,$2,'fixture')",[device,owner]);
  await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[device,await sha256(token)]);
  await db.exec('set role service_role');
  // Local PostgREST-shaped adapter; no actual HTTP server or hosted schema.
  const app=createApp(async(url,init)=>{
   const body=JSON.parse(String(init?.body));
   if(!['prepare_registration','confirm_registration','recover_batch','ingest'].some(name=>String(url)===env.SUPABASE_URL+'/rest/v1/rpc/'+name))throw new Error('Unexpected SQL adapter RPC');
   try{
    const rows=String(url).endsWith('/prepare_registration')
     ?await q('select monitor_v2.prepare_registration($1,$2,$3,$4,$5) result',[body.p_token_hash,body.p_device,body.p_boot,body.p_producer,body.p_uptime_ms])
     :String(url).endsWith('/confirm_registration')
     ?await q('select monitor_v2.confirm_registration($1,$2,$3,$4,$5,$6) result',[body.p_token_hash,body.p_device,body.p_boot,body.p_producer,body.p_uptime_ms,body.p_challenge])
     :String(url).endsWith('/recover_batch')
      ?await q('select monitor_v2.recover_batch($1,$2,$3,$4,$5) result',[body.p_token_hash,body.p_device,body.p_boot,body.p_producer,body.p_batch_id])
      :await q('select monitor_v2.ingest($1,$2::jsonb) result',[body.p_token_hash,JSON.stringify(body.p_batch)]);
    if(loseAck){loseAck=false;throw new Error('simulated lost response');}
    return Response.json(rows[0].result);
   }catch(error){
    if(error instanceof Error&&error.message==='simulated lost response')throw error;
    const e=error as {code?:string;message?:string};
    return Response.json({code:e.code,message:e.message},{status:400});
   }
  });
  const registration={schema_version:2,device_id:device,boot_id:boot,producer_id:producer,uptime_ms:60000};
  const prepared=await app.fetch(request('registration-challenge',registration),env);
  expect(prepared.status).toBe(200);
  const hello=await app.fetch(request('register',{...registration,...await prepared.json()}),env);
  expect(hello.status).toBe(200);
  loseAck=true;
  expect((await app.fetch(request('telemetry',batch,token,true),env)).status).toBe(503);
  const recovered=await app.fetch(request('recover-batch',{schema_version:2,device_id:device,boot_id:boot,producer_id:producer,batch_id:batchId}),env);
  expect(recovered.status).toBe(200);expect(await recovered.json()).toEqual(receipt);
  const replay=await app.fetch(request('telemetry',batch),env);
  expect(replay.status).toBe(200);expect(await replay.json()).toEqual(receipt);
  expect((await q('select count(*)::int n from monitor_v2.receipts'))[0].n).toBe(1);
  expect((await q('select count(*)::int n from monitor_v2.observations'))[0].n).toBe(2);
  expect((await q('select sum(rx_bytes)::text bytes from monitor_v2.traffic_unallocated'))[0].bytes).toBe('18446744073709551615');
  const blocks=(await q('select items from monitor_v2.observation_blocks'))[0].items as unknown[];
  expect(blocks).toEqual([{severity:5,service:'kernel',message:'client [mac] password=[redacted]'}]);
  const altered={...batch,sent_uptime_ms:61000};
  expect((await app.fetch(request('telemetry',altered),env)).status).toBe(400);
  expect((await q('select count(*)::int n from monitor_v2.receipts'))[0].n).toBe(1);
  const neverCommitted={...batch,batch_id:crypto.randomUUID(),items:[{...batch.items[1],seq:2}]};
  const fence=await app.fetch(request('recover-batch',{schema_version:2,device_id:device,boot_id:boot,producer_id:producer,batch_id:neverCommitted.batch_id}),env);
  expect(fence.status).toBe(200);expect(await fence.json()).toEqual({schema_version:2,device_id:device,batch_id:neverCommitted.batch_id,abandoned:true});
  expect((await app.fetch(request('telemetry',neverCommitted),env)).status).toBe(400);
  const replacement=await app.fetch(request('telemetry',{...neverCommitted,batch_id:crypto.randomUUID()}),env);
  expect(replacement.status).toBe(200);
  expect((await q('select count(*)::int n from monitor_v2.observations'))[0].n).toBe(3);
  // Store quality outcomes through the real sanitized gateway and database,
  // including true zero, missing data and disabled sources.
  const common={source_ms:50000,interval_start_ms:null,policy_revision:1,observed_at:null};
  const qualityBatch={...batch,batch_id:crypto.randomUUID(),items:[
   {...common,stream:'memory',seq:1,status:'valid',values:{mem_total_kb:1000,mem_available_kb:0}},
   {...common,stream:'memory',seq:2,status:'partial',values:{mem_total_kb:1000,mem_available_kb:null}},
   {...common,stream:'temperature',seq:1,status:'unavailable',values:{temp_c:null}},
   {...common,stream:'connectivity',seq:1,status:'skipped',detail:{connectivity:{reason:'optional probes disabled'},connectivity_uptime_s:50}},
   {...common,stream:'routing',seq:1,status:'unavailable',detail:{routing_status:{status:'query_failed',total_interfaces:0,rows:[]},routing_status_uptime_s:50}},
  ]};
  const quality=await app.fetch(request('telemetry',qualityBatch),env);
  expect(quality.status).toBe(200);
  expect((await quality.json()).items.map((i:{status:string})=>i.status)).toEqual(Array(5).fill('stored'));
  const rows=await q('select status,mem_available_kb from monitor_v2.observations where stream_id=2 order by seq');
  expect(rows.map(x=>({status:x.status,available:x.mem_available_kb===null?null:Number(x.mem_available_kb)}))).toEqual([{status:1,available:0},{status:2,available:null}]);
  expect((await q('select status,count(*)::int n from monitor_v2.observations group by status order by status')).map(x=>[x.status,x.n])).toEqual([[1,4],[2,1],[3,2],[5,1]]);
  expect((await app.fetch(request('telemetry',qualityBatch),env)).status).toBe(200);
  expect((await q('select count(*)::int n from monitor_v2.observations'))[0].n).toBe(8);

 }finally{await db.close();}
});

// Match the complete actual SQL result, not a success-shaped placeholder.
const billingTotals={rx_bytes_exact:'18446744073709551615',tx_bytes_exact:'0',
 rx_possible_additional:null,tx_possible_additional:null,
 unallocated_all_retained:{rx_bytes:null,tx_bytes:null}};
function monthlyReply(overrides:Record<string,unknown>={}){
 return {mode:'billing_cycle',scope:'combined',policy_scope:'combined',
  start_date:'2026-11-08',end_date:'2026-12-08',previous_start_date:'2026-10-08',
  start_at:'2026-11-07T18:30:00Z',end_at:'2026-12-07T18:30:00Z',
  previous_start_at:'2026-10-07T18:30:00Z',timezone:'Asia/Kolkata',
  billing_start_day:8,policy_revision:'1',policy_effective_at:'2026-11-01T00:00:00Z',
  reference:'2026-12-02T00:00:00Z',computed_at:'2026-12-02T00:00:00Z',
  quota_gb:null,current:billingTotals,previous:billingTotals,...overrides};
}
it('reads monthly views with the owner JWT and writes policy only after authenticating owner',async()=>{
 const jwt='fixture.owner.session.jwt';
 const owner='00000000-0000-4000-8000-000000000099';
 const f=vi.fn<Fetcher>(async(url,init)=>{
  const h=new Headers(init?.headers);
  if(String(url).endsWith('/auth/v1/user')){
   expect(h.get('Authorization')).toBe('Bearer '+jwt);
   return Response.json({id:owner});
  }
  expect(h.get('Content-Profile')).toBe('monitor_v2');
  const args=JSON.parse(String(init?.body));
  if(String(url).endsWith('/monthly_usage_summary')){
   expect(h.get('Authorization')).toBe('Bearer '+jwt);
   expect(args).toEqual({p_device:device,p_mode:'billing_cycle',p_revision:'1'});
   return Response.json(monthlyReply());
  }else{
   expect(h.get('Authorization')).toBeNull();
   expect(args).toEqual({p_owner:owner,p_device:device,p_expected:'1',p_day:8,p_zone:'Asia/Kolkata'});
   return Response.json({revision:'2',scope:'combined',start_day:8,timezone:'Asia/Kolkata',effective_at:'2026-12-02T00:00:00Z'});
  }
 });
 const app=createApp(f);
 const path='https://router.nicx.me/api/v2/devices/'+device;
 expect((await app.fetch(new Request(path+'/monthly-usage?mode=billing_cycle&revision=1',{headers:{Authorization:'Bearer '+jwt}}),env)).status).toBe(200);
 expect((await app.fetch(new Request(path+'/billing-policy',{method:'PUT',headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},body:JSON.stringify({expected_revision:'1',start_day:8,timezone:'Asia/Kolkata'})}),env)).status).toBe(200);
 expect(f).toHaveBeenCalledTimes(3);
});

it('allows explicit capacity shedding only for non-accounting items',async()=>{
 const mixed={...receipt,items:[receipt.items[0],{...receipt.items[1],status:'rejected',reason:'capacity_priority'}]};
 const r=await createApp(async()=>Response.json(mixed)).fetch(request('telemetry',batch),env);
 expect(r.status).toBe(200);expect(await r.json()).toEqual(mixed);
 const bad={...receipt,items:[{...receipt.items[0],status:'rejected',reason:'capacity_priority'},receipt.items[1]]};
 expect((await createApp(async()=>Response.json(bad)).fetch(request('telemetry',batch),env)).status).toBe(503);
});

it('authenticates owner requests and active-device polling with allowlisted kinds',async()=>{
 const owner='00000000-0000-4000-8000-000000000099',id=crypto.randomUUID();
 const job={id,kind:'ppe',expires_at:'2026-11-30T18:40:00Z'};
 const f=vi.fn<Fetcher>(async(url,init)=>{
  const path=String(url);
  if(path.endsWith('/auth/v1/user'))return Response.json({id:owner});
  const args=JSON.parse(String(init?.body));
  if(path.endsWith('/request_diagnostic')){
   expect(args).toEqual({p_owner:owner,p_device:device,p_id:id,p_kind:'ppe'});
   return Response.json(job);
  }
  expect(path.endsWith('/poll_diagnostic')).toBe(true);
  expect(args).toEqual({p_token_hash:await sha256(token),p_device:device,p_boot:boot,p_producer:producer,p_uptime_ms:60000});
  return Response.json({request:job});
 });
 const app=createApp(f),path='devices/'+device+'/diagnostic-requests';
 expect((await app.fetch(request(path,{id,kind:'ppe'},'fixture.owner.session.jwt'),env)).status).toBe(200);
 expect((await app.fetch(request(path,{id,kind:'shell'},'fixture.owner.session.jwt'),env)).status).toBe(400);
 const poll={schema_version:2,device_id:device,boot_id:boot,producer_id:producer,uptime_ms:60000};
 expect(await (await app.fetch(request('diagnostic-poll',poll),env)).json()).toEqual({request:job});
});

it('accepts package jobs and canonical results without private labels or extra backend calls',async()=>{
 const owner=crypto.randomUUID(),id=crypto.randomUUID();
 const job={id,kind:'packages',expires_at:'2026-12-02T12:00:00Z'};
 const snapshot={status:'observed',started_uptime_s:20,finished_uptime_s:21,total_rows:3,rows:[
  {name:'a',version:'1.2.3.4'},{name:'busybox',version:'1:1.37-r1'},{name:'c',version:'nxd_'+'a'.repeat(64)}]};
 const clean={...snapshot,status:'observed_partial',rows:[snapshot.rows[1]]};
 const item={stream:'diagnostics',seq:1,source_ms:30000,interval_start_ms:null,policy_revision:1,observed_at:null,status:'valid',detail:{kind:'packages',request_id:id,snapshot}};
 const body={...batch,items:[item]};
 const ack={schema_version:2,device_id:device,batch_id:batchId,items:[{stream:'diagnostics',seq:1,status:'stored'}]};
 let result:unknown={kind:'packages',request_id:id,snapshot:clean};
 const f=vi.fn<Fetcher>(async(url,init)=>{
  const path=String(url);
  if(path.endsWith('/auth/v1/user'))return Response.json({id:owner});
  const args=JSON.parse(String(init?.body));
  if(path.endsWith('/request_diagnostic')){expect(args.p_kind).toBe('packages');return Response.json(job);}
  if(path.endsWith('/poll_diagnostic'))return Response.json({request:job});
  if(path.endsWith('/diagnostic_result'))return Response.json(result);
  expect(path.endsWith('/ingest')).toBe(true);
  expect(args.p_batch.items[0].detail.snapshot).toEqual(clean);
  return Response.json(ack);
 });
 const app=createApp(f),path='devices/'+device+'/diagnostic-requests';
 const auth='fixture.owner.session.jwt';
 expect((await app.fetch(request(path,{id,kind:'packages'},auth),env)).status).toBe(200);
 expect(await (await app.fetch(request('diagnostic-poll',{schema_version:2,device_id:device,boot_id:boot,producer_id:producer,uptime_ms:60000}),env)).json()).toEqual({request:job});
 f.mockClear();
 for(const gzip of [false,true]){
  const r=await app.fetch(request('telemetry',body,token,gzip),env);
  expect(r.status).toBe(200);expect(await r.json()).toEqual(ack);
 }
 expect(f).toHaveBeenCalledTimes(2);
 f.mockClear();
 for(const bad of [{...snapshot,total_rows:4},{...snapshot,rows:[...snapshot.rows].reverse()},{...snapshot,private:'fixture'},
  {...snapshot,rows:Array.from({length:256},(_,i)=>({name:'p'+String(i).padStart(3,'0'),version:'v'.repeat(128)})),total_rows:256}]){
  const r=await app.fetch(request('telemetry',{...body,items:[{...item,detail:{...item.detail,snapshot:bad}}]}),env);
  expect(r.status).toBe(400);
 }
 expect(f).not.toHaveBeenCalled();
 const read=(authorization?:string)=>app.fetch(new Request('https://router.nicx.me/api/v2/'+path+'/'+id,{headers:authorization?{Authorization:'Bearer '+authorization}:{}}),env);
 expect((await read()).status).toBe(401);expect((await read(token)).status).toBe(401);expect(f).not.toHaveBeenCalled();
 expect(await (await read(auth)).json()).toEqual({result});
 result={kind:'packages',request_id:id,snapshot:{...clean,total_rows:1}};
 expect((await read(auth)).status).toBe(503);
});

it('provisions and rotates V2 credentials with client-held identity and only hashes in SQL',async()=>{
 const calls:Record<string,unknown>[]=[];
 const owner=crypto.randomUUID();
 const f:Fetcher=async(url,init)=>{
  const path=String(url);
  if(path.endsWith('/auth/v1/user'))return Response.json({id:owner});
  const body=JSON.parse(String(init?.body));calls.push(body);
  if(path.endsWith('/issue_enrollment'))return Response.json({expires_at:new Date(Date.now()+600000).toISOString()});
  if(path.endsWith('/enroll_device'))return Response.json({device_id:body.p_device});
  if(path.endsWith('/check_credential'))return Response.json({ok:true,protocol_version:2});
  if(path.endsWith('/credential_status'))return Response.json({revision:'1',revoked:false});
  if(path.endsWith('/change_credential_cas'))return Response.json({ok:true,revision:String(BigInt(body.p_expected)+1n)});
  throw new Error('Unexpected RPC');
 };
 const app=createApp(f);
 const issue=await app.fetch(request('enrollment',{name:'Lab'},'fixture.owner.session.jwt'),env);
 expect(issue.status).toBe(201);
 const code=(await issue.json()).token;
 expect(code).toMatch(/^nxe_[a-f0-9]{64}$/);
 expect(calls[0]).toEqual({p_owner:owner,p_name:'Lab',p_hash:await sha256(code)});
 const enrollment={enrollment_token:code,device_id:device,credential_hash:await sha256(token)};
 for(let i=0;i<2;i++){
  const enrolled=await app.fetch(request('devices/enroll',enrollment),env);
  expect(enrolled.status).toBe(201);expect(await enrolled.json()).toEqual({device_id:device,protocol_version:2});
 }
 expect(calls[1]).toEqual({p_hash:await sha256(code),p_token_hash:enrollment.credential_hash,p_device:device});
 expect(calls[2]).toEqual(calls[1]);
 expect((await app.fetch(request('devices/enroll',{enrollment_token:code}),env)).status).toBe(400);
 const status=await app.fetch(new Request('https://router.nicx.me/api/v2/devices/'+device+'/credential-status',{headers:{Authorization:'Bearer fixture.owner.session.jwt'}}),env);
 expect(await status.json()).toEqual({revision:'1',revoked:false});
 const next='nxd_'+'b'.repeat(64),change={expected_revision:'1',credential_hash:await sha256(next)};
 for(let i=0;i<2;i++){
  const rotated=await app.fetch(request('devices/'+device+'/rotate',change,'fixture.owner.session.jwt'),env);
  expect(rotated.status).toBe(200);expect(await rotated.json()).toEqual({ok:true,revision:'2'});
 }
 expect(calls[4]).toEqual({p_owner:owner,p_device:device,p_expected:'1',p_new_hash:change.credential_hash});
 expect(calls[5]).toEqual(calls[4]);
 expect((await app.fetch(request('devices/'+device+'/revoke',{expected_revision:'2'},'fixture.owner.session.jwt'),env)).status).toBe(200);
 expect(calls[6]).toEqual({p_owner:owner,p_device:device,p_expected:'2',p_new_hash:null});
 expect((await app.fetch(request('credential-check',{device_id:device},next),env)).status).toBe(200);
 expect(JSON.stringify(calls)).not.toContain(next);
 expect(JSON.stringify(calls)).not.toContain(token);
 expect(JSON.stringify(calls)).not.toContain(code);
});

it('requires explicit matching recovery identity and returns the original receipt or fence',async()=>{
 const hello={schema_version:2,device_id:device,boot_id:boot,producer_id:producer,batch_id:batchId};
 const fence={schema_version:2,device_id:device,batch_id:batchId,abandoned:true};
 for(const reply of [receipt,fence]){
  const f=vi.fn<Fetcher>(async(url,init)=>{
   expect(String(url)).toMatch(/\/rpc\/recover_batch$/);
   expect(JSON.parse(String(init?.body))).toEqual({p_token_hash:await sha256(token),p_device:device,p_boot:boot,p_producer:producer,p_batch_id:batchId});
   return Response.json(reply);
  });
  const r=await createApp(f).fetch(request('recover-batch',hello),env);
  expect(r.status).toBe(200);expect(await r.json()).toEqual(reply);
 }
 for(const reply of [{...fence,batch_id:boot},{...fence,abandoned:false},{...fence,items:[]}])
  expect((await createApp(async()=>Response.json(reply)).fetch(request('recover-batch',hello),env)).status).toBe(503);
});

it('rejects untyped or inconsistent agent-health detail before accessing SQL',async()=>{
 const f=vi.fn<Fetcher>();const app=createApp(f);
 const health={stream:'agent_health',seq:2,source_ms:10000,interval_start_ms:null,policy_revision:1,observed_at:null,status:'partial',detail:{local_loss_count:0}};
 expect((await app.fetch(request('telemetry',{...batch,items:[health]}),env)).status).toBe(400);
 expect(f).not.toHaveBeenCalled();
 const detail={coverage:{version:1,streams:{traffic:[2,1,3,0,4,1]}},local_loss_count:5,skipped_slots:2,server_rejected_count:4,reader_dropped_occurrences:null,queue_allocated_kb:16,adaptive_active:0,source_uptime_s:10};
 const valid={...health,detail};
 f.mockImplementation(async(_url,init)=>{
  expect(JSON.parse(String(init?.body)).p_batch.items[0].detail).toEqual(detail);
  return Response.json({...receipt,items:[{stream:'agent_health',seq:2,status:'stored'}]});
 });
 expect((await app.fetch(request('telemetry',{...batch,items:[valid]}),env)).status).toBe(200);
 expect(f).toHaveBeenCalledTimes(1);
});

it('restricts uplink billing scope to known roles and forwards it under the owner JWT',async()=>{
 const jwt='fixture.owner.session.jwt';
 const f=vi.fn<Fetcher>(async(url,init)=>{
  expect(String(url)).toMatch(/monthly_usage_summary$/);
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer '+jwt);
  expect(JSON.parse(String(init?.body))).toEqual({p_device:device,p_mode:'calendar_month',p_scope:'usbwan'});
  // Calendar month ignores the saved billing day 8; SQL reports day-one
  // civil boundaries even when the selected policy has a different day.
  return Response.json(monthlyReply({mode:'calendar_month',scope:'usbwan',
   start_date:'2026-12-01',end_date:'2027-01-01',previous_start_date:'2026-11-01',
   start_at:'2026-11-30T18:30:00Z',end_at:'2026-12-31T18:30:00Z',
   previous_start_at:'2026-10-31T18:30:00Z',start_day:1}));
 });
 const app=createApp(f);
 const get=(scope:string)=>app.fetch(new Request('https://router.nicx.me/api/v2/devices/'+device+'/monthly-usage?mode=calendar_month&scope='+scope,{headers:{Authorization:'Bearer '+jwt}}),env);
 expect((await get('lan')).status).toBe(400);
 expect(f).not.toHaveBeenCalled();
 expect((await get('usbwan')).status).toBe(200);
 expect(f).toHaveBeenCalledTimes(1);
});

it('preserves log identity and group count when redaction expands message beyond its budget',async()=>{
 const item={...batch.items[1],detail:{severity:5,service:'kernel',message:'password=x '.repeat(90),count:19}};
 const expected={...receipt,items:[receipt.items[1]]};
 const f=vi.fn<Fetcher>(async(_url,init)=>{
  const actual=JSON.parse(String(init?.body)).p_batch.items[0];
  expect(actual.seq).toBe(item.seq);
  expect(actual.detail).toEqual({severity:5,service:'kernel',message:'[message omitted: byte budget]',message_omitted:'byte_budget',count:19});
  return Response.json(expected);
 });
 const res=await createApp(f).fetch(request('telemetry',{...batch,items:[item]}),env);
 expect(res.status).toBe(200);
 expect(await res.json()).toEqual(expected);
});

it('reduces only enough log message text to preserve an expanded batch',async()=>{
 const items=Array.from({length:100},(_,i)=>({...batch.items[1],seq:i+1,detail:{severity:5,service:'kernel',message:'password=x '.repeat(40)+'x'.repeat(220),count:19}}));
 const expected={...receipt,items:items.map(i=>({stream:'logs',seq:i.seq,status:'stored'}))};
 const f=vi.fn<Fetcher>(async(_url,init)=>{
  const actual=JSON.parse(String(init?.body)).p_batch.items;
  expect(actual.map((i:any)=>i.seq)).toEqual(items.map(i=>i.seq));
  const omitted=actual.filter((i:any)=>i.detail.message_omitted==='byte_budget');
  expect(omitted.length).toBeGreaterThan(0);
  expect(omitted.length).toBeLessThan(items.length);
  expect(actual.every((i:any)=>i.detail.count===19)).toBe(true);
  expect(JSON.stringify(actual)).not.toContain('password=x');
  return Response.json(expected);
 });
 const res=await createApp(f).fetch(request('telemetry',{...batch,items}),env);
 expect(res.status).toBe(200);
 expect(await res.json()).toEqual(expected);
});

it('authenticates and routes independent uplink policy edits without accepting arbitrary scopes',async()=>{
 const jwt='fixture.owner.session.jwt',owner='00000000-0000-4000-8000-000000000099';
 const f=vi.fn<Fetcher>(async(url,init)=>{
  if(String(url).endsWith('/auth/v1/user'))return Response.json({id:owner});
  expect(new Headers(init?.headers).get('Authorization')).toBeNull();
  expect(JSON.parse(String(init?.body))).toEqual({p_owner:owner,p_device:device,p_expected:'3',p_day:25,p_zone:'UTC',p_quota_gb:75,p_scope:'usbwan'});
  return Response.json({revision:'4',scope:'usbwan',start_day:25,timezone:'UTC',effective_at:'2026-12-02T00:00:00Z'});
 });
 const app=createApp(f),path='https://router.nicx.me/api/v2/devices/'+device+'/billing-policy';
 const put=(scope:string)=>app.fetch(new Request(path,{method:'PUT',headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},body:JSON.stringify({scope,expected_revision:'3',start_day:25,timezone:'UTC',quota_gb:75})}),env);
 expect((await put('lan')).status).toBe(400);
 expect((await put('usbwan')).status).toBe(200);
});

it('bounds daily history before RPC, forwards only the owner JWT and rejects scope substitution',async()=>{
 const jwt='fixture.owner.session.jwt',query='from=2026-11-01&to=2026-11-02&timezone=UTC&scope=usbwan';
 const reply={device_id:device,scope:'usbwan',timezone:'UTC',from:'2026-11-01',to:'2026-11-02',computed_at:'2026-12-02T00:00:00Z',rows:[{
  day:'2026-11-01',start_at:'2026-11-01T00:00:00Z',end_at:'2026-11-02T00:00:00Z',totals:{rx_bytes_exact:'18446744073709551615',tx_bytes_exact:'0',rx_possible_additional:null,tx_possible_additional:null,wall_coverage:{elapsed_ms:'86400000',rx_observed_wall_ms:'10000',tx_observed_wall_ms:'0',rx_unconfirmed_ms:'86390000',tx_unconfirmed_ms:'86400000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false}}
 }]};
 let response=reply;
 const f=vi.fn<Fetcher>(async(url,init)=>{
  expect(String(url)).toMatch(/daily_usage_history$/);
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer '+jwt);
  expect(JSON.parse(String(init?.body))).toEqual({p_device:device,p_from:'2026-11-01',p_to:'2026-11-02',p_zone:'UTC',p_scope:'usbwan'});
  return Response.json(response);
 });
 const app=createApp(f),url='https://router.nicx.me/api/v2/devices/'+device+'/daily-usage?';
 const get=(q=query,auth=jwt)=>app.fetch(new Request(url+q,{headers:{Authorization:'Bearer '+auth}}),env);
 expect((await get(query,token)).status).toBe(401);
 expect((await get(query.replace('2026-11-02','2026-12-03'))).status).toBe(400);
 expect((await get(query.replace('2026-11-01','2026-02-30'))).status).toBe(400);
 expect(f).not.toHaveBeenCalled();
 const r=await get();expect(r.status).toBe(200);expect(await r.json()).toEqual(reply);
 response={...reply,scope:'combined'};
 expect((await get()).status).toBe(503);
});

it('owner-only label changes use exact scoped CAS and reject raw MACs, device tokens and mismatched replies',async()=>{
 const owner=crypto.randomUUID(),client='a'.repeat(32),jwt='fixture.owner.session.jwt';
 let invalid=false;
 const f=vi.fn<Fetcher>(async(url,init)=>{
  if(String(url).endsWith('/auth/v1/user'))return Response.json({id:owner});
  const args=JSON.parse(String(init?.body));
  expect(args.p_owner).toBe(owner);expect(args.p_device).toBe(device);
  expect(new Headers(init?.headers).get('Authorization')).toBeNull();
  if(String(url).endsWith('/rename_device')){
   expect(args).toEqual({p_owner:owner,p_device:device,p_expected:'Old',p_name:'New'});
   return Response.json({device_id:invalid?owner:device,name:'New'});
  }
  expect(String(url)).toMatch(/set_client_name$/);
  expect(args).toEqual({p_owner:owner,p_device:device,p_client:client,p_expected:'Laptop',p_name:null});
  return Response.json({device_id:device,client_id:client,name:null});
 });
 const app=createApp(f),base='https://router.nicx.me/api/v2/devices/'+device;
 const send=(path:string,method:string,body:unknown,auth=jwt)=>app.fetch(new Request(base+path,{method,headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
 expect((await send('/client-names/aa:bb:cc:dd:ee:ff','PUT',{expected:null,name:'x'})).status).toBe(400);
 expect((await send('/name','PATCH',{expected:'Old',name:'New'},token)).status).toBe(401);
 expect((await send('/name','PATCH',{expected:'Old',name:'\x01'})).status).toBe(400);
 expect(f).not.toHaveBeenCalled();
 expect(await (await send('/name','PATCH',{expected:'Old',name:' New '})).json()).toEqual({device_id:device,name:'New'});
 expect(await (await send('/client-names/'+client,'PUT',{expected:'Laptop',name:null})).json()).toEqual({device_id:device,client_id:client,name:null});
 invalid=true;expect((await send('/name','PATCH',{expected:'Old',name:'New'})).status).toBe(503);
});


it('rejects mismatched monthly billing scope, mode, revision, reference and inherited quota',async()=>{
 const jwt='fixture.owner.session.jwt',path='https://router.nicx.me/api/v2/devices/'+device;
 const query='?mode=billing_cycle&scope=usbwan&revision=1&reference=2026-12-02T05%3A30%3A00%2B05%3A30';
 const valid=monthlyReply({scope:'usbwan'});
 let reply:unknown=valid;
 const app=createApp(async()=>Response.json(reply));
 const get=()=>app.fetch(new Request(path+'/monthly-usage'+query,{headers:{Authorization:'Bearer '+jwt}}),env);
 const r=await get();expect(r.status).toBe(200);
 expect(await r.json()).toEqual(valid); // preserve exact bytes and SQL provenance
 // SQL source can contain additional unreviewed metadata. A read-only
 // response must expose only verified fields while retaining every legitimate
 // exact byte, status, elapsed wall interval, previous period and SQL time.
 const complete={...valid,start_day:8,current:{...billingTotals,
  rx_count:2,tx_count:1,rx_reported_interval_ms:'60000',tx_reported_interval_ms:'40000',
  unallocated_all_retained:{rx_bytes:null,tx_bytes:null,rx_count:0,tx_count:0,
   rx_reported_interval_ms:'0',tx_reported_interval_ms:'0'},
  wall_coverage:{elapsed_ms:'86400000',rx_observed_wall_ms:'60000',tx_observed_wall_ms:'40000',
   rx_unconfirmed_ms:'86340000',tx_unconfirmed_ms:'86360000',
   rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false}}};
 reply={...complete,unverified_owner_private:'do-not-echo',
  current:{...complete.current,unverified_dns_query:'private-dns-sentinel'}};
 const sanitized=await get();
 expect(sanitized.status).toBe(200);
 expect(await sanitized.json()).toEqual(complete);
 for(const bad of [
  {...valid,scope:'combined'},{...valid,mode:'calendar_month'},
  {...valid,policy_revision:'2'},{...valid,reference:'2026-12-02T00:00:01Z'},
  {...valid,policy_effective_at:null},{...valid,quota_gb:100},
  {...valid,start_date:'2026-02-30'},{...valid,end_date:'2026-11-31'},
  {...valid,previous_start_date:'2026-09-31'},
  {...valid,end_date:'2026-10-08'},{...valid,previous_start_date:'2026-12-08'},
  {...valid,end_at:'2026-10-07T18:30:00Z'},{...valid,previous_start_at:'2026-11-07T18:30:01Z'},
  {...valid,current:{...billingTotals,rx_bytes_exact:9007199254740992}},
  {ok:true},
 ]){reply=bad;expect((await get()).status).toBe(503);}
});

it('rejects substituted or stale billing policy replies while allowing exact idempotent CAS',async()=>{
 const jwt='fixture.owner.session.jwt',owner='00000000-0000-4000-8000-000000000099';
 const valid={revision:'3',scope:'usbwan',start_day:25,timezone:'UTC',effective_at:'2026-12-02T00:00:00Z'};
 let reply:unknown=valid;
 const app=createApp(async url=>Response.json(String(url).endsWith('/auth/v1/user')?{id:owner}:reply));
 const put=()=>app.fetch(new Request('https://router.nicx.me/api/v2/devices/'+device+'/billing-policy',{
  method:'PUT',headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},
  body:JSON.stringify({scope:'usbwan',expected_revision:'3',start_day:25,timezone:'UTC'}),
 }),env);
 const success=await put();
 expect(success.status).toBe(200);expect(await success.json()).toEqual(valid);
 // A SQL mutation can already have committed when extra backend metadata
 // appears. Return only parsed fields (no leak), not a false failed write.
 reply={...valid,private_unverified:'do-not-expose'};
 const normalized=await put();
 expect(normalized.status).toBe(200);
 expect(await normalized.json()).toEqual(valid);
 // Malformed or substituted source-of-truth fields must remain rejected.
 for(const bad of [{...valid,scope:'combined'},{...valid,revision:'2'},{...valid,start_day:24},
  {...valid,timezone:'Asia/Kolkata'},{...valid,effective_at:null},{ok:true}]){
  reply=bad;
  const res=await put();
  expect(res.status).toBe(503);
  expect(JSON.stringify(await res.json())).not.toContain('do-not-expose');
 }
});


it('validates dynamic uplink bytes and preserves opaque identities through redaction',async()=>{
 const ids=['a','b','c','d'].map(x=>'uplink:'+x.repeat(32));
 const row=(ifindex:number,rx_bytes_delta:string,tx_bytes_delta:string)=>({ifindex,rx_bytes_delta,tx_bytes_delta});
 const item={...batch.items[0],values:{rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'},
  detail:{uplink_scope_ids:ids,uplinks:Object.fromEntries(ids.map((k,i)=>[k,row(i+1,i===0?'18446744073709551615':'0','0')]))}};
 const expected={...receipt,items:[receipt.items[0]]};
 const f=vi.fn<Fetcher>(async(_url,init)=>{
  expect(JSON.parse(String(init?.body)).p_batch.items).toEqual([item]);
  return Response.json(expected);
 });
 const app=createApp(f);
 expect((await app.fetch(request('telemetry',{...batch,items:[item]},token,true),env)).status).toBe(200);
 expect(f).toHaveBeenCalledTimes(1);
 const missing={...item,detail:{...item.detail,uplinks:{[ids[0]]:row(1,'18446744073709551615','0')}}};
 expect((await app.fetch(request('telemetry',{...batch,items:[missing]}),env)).status).toBe(400);
 expect(f).toHaveBeenCalledTimes(1);
});

it('serves bounded owner-only dynamic billing scope discovery with explicit membership and revision',async()=>{
 const jwt='fixture.owner.session.jwt',a='uplink:'+'a'.repeat(32),b='uplink:'+'b'.repeat(32);
 const valid={device_id:device,observed_at:'2026-12-02T00:00:00Z',
  reported_membership:{producer_key:'2',source_ms:20000,effective_at:'2026-12-02T00:00:00Z',scope_ids:[a]},
  scopes:[{scope:b,first_received_at:'2026-12-01T00:00:00Z',configured:false,policy_revision:'3',
   policy_scope:b,start_day:25,timezone:'America/New_York',quota_gb:75,policy_effective_at:'2026-12-01T00:00:00Z'}],
  next:null,has_more:false};
 let reply:unknown=valid;
 const f=vi.fn<Fetcher>(async(url,init)=>{
  expect(String(url)).toMatch(/billing_scope_catalog$/);
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer '+jwt);
  expect(JSON.parse(String(init?.body))).toEqual({p_device:device,p_after:a,p_limit:1});
  return Response.json(reply);
 });
 const app=createApp(f),base='https://router.nicx.me/api/v2/devices/'+device+'/billing-scopes?';
 const get=(query='after='+a+'&limit=1',auth=jwt)=>app.fetch(new Request(base+query,{headers:{Authorization:'Bearer '+auth}}),env);
 expect((await get(undefined,token)).status).toBe(401);
 expect((await get('after=wan&limit=1')).status).toBe(400);
 expect((await get('after='+a+'&limit=101')).status).toBe(400);
 expect(f).not.toHaveBeenCalled();
 const r=await get();expect(r.status).toBe(200);expect(await r.json()).toEqual(valid);
 for(const bad of [{...valid,device_id:boot},{...valid,scopes:[{...valid.scopes[0],scope:a,configured:true,policy_scope:a}]},
  {...valid,scopes:[{...valid.scopes[0],configured:true}]},
  {...valid,scopes:[{...valid.scopes[0],policy_scope:'combined'}]},{...valid,has_more:true}]){
  reply=bad;expect((await get()).status).toBe(503);
 }
});


it('sets and deletes multiple owner-scoped rules without losing the explicit identity or V1 comparison semantics',async()=>{
 const owner=crypto.randomUUID(),rule_id=crypto.randomUUID(),auth='fixture.owner.session.jwt';
 const body={rule_id,metric:'mem_available_kb',enabled:true,operator:'lt',threshold:100000,hysteresis:10000,duration_s:86400,max_gap_s:10800,cooldown_s:604800};
 const path='https://router.nicx.me/api/v2/devices/'+device+'/alert-rule';
 const calls:string[]=[];let mismatch=false;
 const f:Fetcher=async(url,init)=>{
  const route=String(url);calls.push(route);
  if(route.endsWith('/auth/v1/user'))return Response.json({id:owner});
  if(route.endsWith('/set_alert_rule')){
   expect(JSON.parse(String(init?.body))).toEqual({p_owner:owner,p_device:device,p_metric:body.metric,p_enabled:true,p_threshold:100000,p_hysteresis:10000,p_duration:86400,p_gap:10800,p_rule:rule_id,p_operator:'lt',p_cooldown:604800});
   return Response.json({ok:true,rule_id:mismatch?crypto.randomUUID():rule_id});
  }
  expect(route).toMatch(/delete_alert_rule$/);
  expect(JSON.parse(String(init?.body))).toEqual({p_owner:owner,p_device:device,p_rule:rule_id});
  return Response.json({ok:true});
 };
 const app=createApp(f);
 const put=(value:unknown,bearer=auth)=>app.fetch(new Request(path,{method:'PUT',headers:{Authorization:'Bearer '+bearer,'Content-Type':'application/json'},body:JSON.stringify(value)}),env);
 expect((await put(body,token)).status).toBe(401);expect(calls).toHaveLength(0);
 expect((await put({...body,duration_s:86401})).status).toBe(400);
 expect((await put({...body,operator:'gte'})).status).toBe(400);
 expect(await (await put(body)).json()).toEqual({ok:true,rule_id});
 mismatch=true;expect((await put(body)).status).toBe(503);
 const del=await app.fetch(new Request(path+'/'+rule_id,{method:'DELETE',headers:{Authorization:'Bearer '+auth}}),env);
 expect(del.status).toBe(200);expect(await del.json()).toEqual({ok:true});
});
