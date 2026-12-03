import {describe,it,expect,vi} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {createApp} from '../../apps/worker/src/app';
import type {Fetcher,Env} from '../../apps/worker/src/db';
import {archiveManifestReplySchema,archivePageReplySchema,archiveManifestSchema,archivePageSchema,verifyArchiveContent,maxArchiveBytes} from '../../packages/shared/src/v2/archive';

const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const encode=(x:unknown)=>JSON.stringify(x)+'\n';
const env:Env={SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_fixture',APP_ORIGIN:'https://fixture.invalid'};
function fixture(lineage='effective_zone_history_imports_day31',telemetry?:{section:string;row:unknown}){
 const owner=randomUUID(),device=randomUUID(),source=device,archive=randomUUID();
 const row={day:'2026-11-30',interface_name:'eth0',role:'wan',rx_bytes:'9007199254740993',tx_bytes:'0',coverage_s:null,
  cutover_at:'2026-12-01 08:03:49.967341+00',recovered_rx_bytes:'9007199254741016',recovered_tx_bytes:'123.25',rx_adjustment:'-23',tx_adjustment:'-123.25'};
 const data={archive_id:archive,section:telemetry?.section??'historical_imports',page:0,rows:[telemetry?.row??row]};
 const page=encode(data);
 const absent={state:'present',rows:0,pages:[]};
 const manifest=encode({version:2,archive_id:archive,owner_id:owner,device_id:source,frozen_at:'2026-12-02T08:03:49.998633+00:00',
  source_lineage:lineage,billing_timezone:'Asia/Kolkata',billing_day:8,
  billing_source_policy:{lineage,raw_day:'8',raw_zone:'Asia/Kolkata'},
  precision:'original_v1_rows_separate_from_v2_no_automatic_sum',sections:{daily:absent,buckets:absent,diagnostics:absent,raw_samples:absent,rollups:absent,logs:absent,boots:absent,latest:absent,diagnostic_observations:absent,
   historical_imports:absent,[data.section]:{state:'present',rows:1,pages:[{page:0,rows:1,bytes:Buffer.byteLength(page),sha256:hash(page)}]}}});
 const association={archive_id:archive,v2_device_id:device,owner_id:owner,source_device_id:source,frozen_at:'2026-12-02T08:03:49.998633Z',
  manifest_bytes:Buffer.byteLength(manifest),manifest_sha256:hash(manifest)};
 const state={allowed:true,active:true,eraseAfterRead:false,corrupt:false,oversized:false,missing:false,redirect:false,foreignBinding:false,storageCalls:0};
 const f=vi.fn<Fetcher>(async(url,init)=>{
  const path=new URL(String(url)).pathname;
  if(path==='/auth/v1/user')return Response.json({id:owner});
  if(path.endsWith('/legacy_archive_access')){
   const q=JSON.parse(String(init?.body));expect(q.p_owner).toBe(owner);expect(q.p_device).toBe(device);
   if(!state.allowed)return Response.json({code:'42501',message:'device not owned'},{status:403});
   return Response.json(!state.active||(q.p_archive&&q.p_archive!==archive)?null:state.foreignBinding?{...association,owner_id:randomUUID()}:association);
  }
  state.storageCalls++;
  expect(init?.redirect).toBe('manual');
  expect(new Headers(init?.headers).get('apikey')).toBe(env.SUPABASE_SECRET_KEY);
  expect(new Headers(init?.headers).has('Authorization')).toBe(false);
  expect(path.startsWith('/storage/v1/object/authenticated/router-diagnostics/legacy-v1/'+archive+'/')).toBe(true);
  const body=path.endsWith('/manifest.json')?manifest:page;
  if(state.eraseAfterRead)state.active=false;
  if(state.missing)return new Response(null,{status:404});
  if(state.redirect)return new Response(null,{status:302,headers:{Location:'https://other.invalid/private'}});
  if(state.oversized)return new Response(body+'x'.repeat(maxArchiveBytes));
  if(state.corrupt)return new Response(body.replace(/^./,'!'));
  return new Response(body);
 });
 const app=createApp(f);
 const path='/api/v2/devices/'+device+'/legacy-archive',suffix='/'+archive+'/'+data.section+'/0?manifest_sha256='+association.manifest_sha256;
 const get=(s='',auth='fixture.owner.session.jwt')=>app.fetch(new Request('https://fixture.invalid'+path+s,{headers:{Authorization:'Bearer '+auth}}),env);
 return {get,manifest,page,state,association,archive,suffix,data,f,app,path};
}
describe('immutable legacy archive owner reads',()=>{
 it('verifies original bytes and preserves signed fractional and >2^53 values',async()=>{
  const x=fixture();let r=await x.get();expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toBe('no-store');
  const m=archiveManifestReplySchema.parse(await r.json());expect(m.content).toBe(x.manifest);
  archiveManifestSchema.parse(await verifyArchiveContent(m.content,m.manifest_bytes,m.manifest_sha256));
  r=await x.get(x.suffix);expect(r.status).toBe(200);const p=archivePageReplySchema.parse(await r.json());expect(p.next_page).toBeNull();expect(p.content).toBe(x.page);
  expect(archivePageSchema.parse(await verifyArchiveContent(p.content,p.page_bytes,p.page_sha256))).toEqual(x.data);
  expect(x.state.storageCalls).toBe(3);
 });
 it('denies wrong owner and stale identities before reading storage',async()=>{
  const x=fixture();expect((await x.get('','nxd_'+'a'.repeat(64))).status).toBe(401);expect(x.f).not.toHaveBeenCalled();
  x.state.allowed=false;expect((await x.get()).status).toBe(403);x.state.allowed=true;
  expect((await x.get('/'+randomUUID()+'/historical_imports/0?manifest_sha256='+x.association.manifest_sha256)).status).toBe(404);
  expect((await x.get('/'+x.archive+'/historical_imports/0?manifest_sha256='+'f'.repeat(64))).status).toBe(409);
  x.state.foreignBinding=true;expect((await x.get()).status).toBe(503);x.state.foreignBinding=false;
  expect(x.state.storageCalls).toBe(0);
 });
 it('rejects missing, corrupt, oversized and redirect responses without returning content',async()=>{
  for(const key of ['missing','corrupt','oversized','redirect'] as const){
   const x=fixture();x.state[key]=true;const r=await x.get();expect(r.status).toBe(503);expect(await r.json()).toEqual({error:'archive_unavailable'});
  }
 });
 it('rechecks association after storage reads and never reuses revoked cache',async()=>{
  const x=fixture();x.state.eraseAfterRead=true;expect((await x.get()).status).toBe(404);
  const n=x.state.storageCalls;expect((await x.get()).status).toBe(404);expect(x.state.storageCalls).toBe(n);
  x.state.eraseAfterRead=false;x.state.active=true;expect((await x.get(x.suffix)).status).toBe(200);
 });
 it('preserves the verified fifth as-of history lineage without merging ledgers',async()=>{
  const x=fixture('effective_zone_history_asof_day31');
  const reply=archiveManifestReplySchema.parse(await (await x.get()).json());
  const root=archiveManifestSchema.parse(await verifyArchiveContent(reply.content,reply.manifest_bytes,reply.manifest_sha256));
  expect(root.source_lineage).toBe('effective_zone_history_asof_day31');
  expect(root.sections.historical_imports.state).toBe('present');
  expect((await x.get(x.suffix)).status).toBe(200);
  expect(archiveManifestSchema.safeParse({...root,billing_source_policy:{...root.billing_source_policy,lineage:'effective_zone_history_imports_day31'}}).success).toBe(false);
 });
 it('does not mount archive reads on V1 routes',async()=>{
  const x=fixture(),headers={Authorization:'Bearer fixture.owner.session.jwt'};
  expect((await x.app.fetch(new Request('https://fixture.invalid'+x.path.replace('/v2/','/v1/'),{headers}),env)).status).toBe(404);
  expect(x.f).not.toHaveBeenCalled();
 });
 it('rejects incorrect section, index, metadata and unknown fields',async()=>{
  const x=fixture();expect((await x.get('/'+x.archive+'/untrusted/0?manifest_sha256='+x.association.manifest_sha256)).status).toBe(400);
  expect((await x.get('/'+x.archive+'/historical_imports/0000?manifest_sha256='+x.association.manifest_sha256)).status).toBe(400);
  expect((await x.get('/'+x.archive+'/daily/0?manifest_sha256='+x.association.manifest_sha256)).status).toBe(404);
  expect(archivePageSchema.safeParse({...x.data,rows:[{...x.data.rows[0],rx_bytes:9007199254740992}]}).success).toBe(false);
  expect(archivePageSchema.safeParse({...x.data,rows:[{...x.data.rows[0],object_path:'private'}]}).success).toBe(false);
  await expect(verifyArchiveContent(x.page.trim(),Buffer.byteLength(x.page),hash(x.page))).rejects.toThrow('archive_size_mismatch');
 });
});

it('serves all six imported telemetry sections without rounding original records',async()=>{
 const at='2026-11-30T12:34:56.123456+00:00',boot_id=randomUUID(),id=randomUUID();
 const common={boot_id,seq:1,observed_at:null,received_at:at,uptime_s:1,cpu_pct:0,load1:null,mem_total_kb:1,mem_available_kb:0,temp_c:null,rx_bytes_delta:0,tx_bytes_delta:null,elapsed_s:1,detail:{cpu:{cores:{cpu0:0}},token:'[redacted]'},interfaces:[]};
 const rows={
  raw_samples:{...common,effective_at:at,mem_free_kb:0,cached_kb:null,slab_kb:null,sreclaimable_kb:null,sunreclaim_kb:null},
  rollups:{resolution_s:60,bucket:at,sample_count:1,cpu_min:0,cpu_max:0,cpu_sum:0,cpu_count:1,mem_available_min:0,mem_available_max:0,mem_available_sum:0,mem_available_count:1,temp_min:null,temp_max:null,temp_sum:null,temp_count:0,rx_bytes:0,tx_bytes:null,coverage_s:1,rx_delta_count:1,tx_delta_count:null},
  logs:{id,boot_id,seq:1,observed_at:null,received_at:at,uptime_s:1,severity:5,service:'fixture',message:'sanitized log',count:1,first_at:null,last_at:null},
  boots:{boot_id,first_seen_at:at,last_seen_at:at,inventory:{model:'fixture'},discarded_through_seq:-1,discarded_log_through_seq:-1,uptime_origin_at:null},
  latest:common,
  diagnostic_observations:{id,boot_id,created_at:at,payload:{fixture:true}},
 };
 for(const [section,record] of Object.entries(rows)){
  // Simulate exact source JSONB numeric text beyond JS safe integer.
  const text=JSON.stringify(record).replace('"seq":1','"seq":9007199254740993').replace('"rx_bytes":0','"rx_bytes":12345678901234567890.125');
  const x=fixture('effective_zone_history_asof_day31',{section,row:{at,record:text}});
  const response=await x.get(x.suffix);expect(response.status).toBe(200);
  const reply=archivePageReplySchema.parse(await response.json());expect(reply.content).toBe(x.page);
  const page=archivePageSchema.parse(await verifyArchiveContent(reply.content,reply.page_bytes,reply.page_sha256));
  expect(page.rows[0]).toEqual({at,record:text});
 }
});
it('rejects unsafe historical records, timestamp mismatch and unrelated settings',async()=>{
 const at='2026-11-30T12:34:56.123456+00:00',archive_id=randomUUID(),id=randomUUID(),boot_id=randomUUID();
 const diag={id,boot_id,created_at:at,payload:{fixture:true}};
 const validate=(record:unknown,t=at)=>archivePageSchema.safeParse({archive_id,page:0,section:'diagnostic_observations',rows:[{at:t,record:JSON.stringify(record)}]}).success;
 expect(validate(diag)).toBe(true);
 for(const value of [{...diag,object_path:'private'},{...diag,config:{}},{...diag,payload:{token:'unredacted'}},{...diag,payload:{nested:['nxd_'+'a'.repeat(64)]}},{...diag,payload:{x:'192.0.2.1'}},{...diag,id:'bad'}])expect(validate(value)).toBe(false);
 expect(validate(diag,'2026-11-30T12:34:57.123456+00:00')).toBe(false);
 const x=fixture(),manifest=JSON.parse(x.manifest);
 expect(archiveManifestSchema.safeParse({...manifest,version:1}).success).toBe(false);
 expect(archiveManifestSchema.safeParse({...manifest,billing_source_policy:{...manifest.billing_source_policy,raw_quota:'250'}}).success).toBe(false);
 expect(archiveManifestSchema.safeParse({...manifest,sections:{...manifest.sections,raw_samples:{state:'absent_in_source',rows:null,pages:[]}}}).success).toBe(false);
});

it('shares diagnostic JSON depth/key/array bounds and rejects an oversized complete page',()=>{
 const at='2026-11-30T12:34:56.123456+00:00',archive_id=randomUUID(),id=randomUUID(),boot_id=randomUUID();
 const row=(payload:unknown)=>({at,record:JSON.stringify({id,boot_id,created_at:at,payload})});
 const page=(rows:unknown[])=>({archive_id,section:'diagnostic_observations',page:0,rows});
 let deep:unknown='safe';
 for(let i=0;i<9;i++)deep={nested:deep};
 for(const payload of [deep,Array(257).fill(0),JSON.parse('{"nested":{"constructor":"invalid"}}')])
  expect(archivePageSchema.safeParse(page([row(payload)])).success).toBe(false);
 const large=row({text:'界'.repeat(19000)});
 expect(archivePageSchema.safeParse(page([large])).success).toBe(true);
 expect(archivePageSchema.safeParse(page(Array(4).fill(large))).success).toBe(true);
 const oversizedPage=archivePageSchema.safeParse(page(Array(5).fill(large)));
 expect(oversizedPage.success).toBe(false);
 if(!oversizedPage.success)expect(oversizedPage.error.issues).toEqual([
  expect.objectContaining({code:'custom',path:[],message:'Archive page exceeds UTF-8 byte limit'}),
 ]);
 const {archive_id:archive,v2_device_id,manifest_bytes,manifest_sha256}=fixture().association;
 const content='界'.repeat(Math.floor(maxArchiveBytes/3))+'x';
 expect(Buffer.byteLength(content)).toBe(maxArchiveBytes);
 const reply={archive_id:archive,v2_device_id,manifest_bytes,manifest_sha256,
  section:'diagnostic_observations',page:0,page_bytes:maxArchiveBytes,page_sha256:hash(content),next_page:null,content};
 // Strict reply shape and the exact UTF-8 boundary must pass independently
 // of storage/content-integrity checks. Only one extra byte crosses the cap.
 expect(archivePageReplySchema.safeParse(reply).success).toBe(true);
 const oversized=content+'x';
 expect(oversized.length).toBeLessThan(maxArchiveBytes);
 expect(Buffer.byteLength(oversized)).toBe(maxArchiveBytes+1);
 const rejected=archivePageReplySchema.safeParse({...reply,content:oversized,page_sha256:hash(oversized)});
 expect(rejected.success).toBe(false);
 if(!rejected.success)expect(rejected.error.issues).toEqual([
  expect.objectContaining({code:'custom',path:['content']}),
 ]);
});

it('rejects repeated keys at any depth before preserving original historical JSON text',async()=>{
 const at='2026-11-30T12:34:56.123456+00:00',id=randomUUID(),boot_id=randomUUID();
 const prefix=JSON.stringify({id,boot_id,created_at:at}).slice(0,-1)+',"payload":';
 const check=(record:string)=>archivePageSchema.safeParse({archive_id:randomUUID(),section:'diagnostic_observations',page:0,rows:[{at,record}]});
 // Repeated names in independent objects and escaped syntax inside strings
 // are valid; preserve arbitrary precision and the original exact text.
 const valid=prefix+'{"array":[{"same":9007199254740993},{"same":2}],"text":"quoted \\"key\\" : { [ ] }","escaped":"\\u0061"}'+'}';
 const good=check(valid);expect(good.success).toBe(true);
 if(good.success)expect(good.data.rows[0]).toEqual({at,record:valid});
 const invalid=[
  prefix+'{"token":"fixture-unredacted","token":"[redacted]"}'+'}',
  prefix+'{"nested":[{"a":1,"\\u0061":2}]}'+'}',
  prefix+'{"nested":{"safe":1,"safe":1}}'+'}',
  prefix+'{"ok":1},"payload":{"ok":2}}',
  prefix+'{"token":"[redacted]","token":"[redacted]"}'+'}',
 ];
 for(const record of invalid){
  const result=check(record);expect(result.success).toBe(false);
  if(!result.success)expect(result.error.issues).toEqual([expect.objectContaining({code:'custom',path:['rows',0],message:'Invalid imported telemetry record'})]);
 }
 // Even digest-verified archived original text must not be served if its
 // record has an ambiguous object; valid JSONB source records never do.
 const x=fixture('effective_zone_history_asof_day31',{section:'diagnostic_observations',row:{at,record:invalid[0]}});
 const response=await x.get(x.suffix);expect(response.status).toBe(503);
 expect(await response.json()).toEqual({error:'archive_unavailable'});
});


it('rejects non-finite parsed scalar numbers without rounding valid original text',()=>{
 const at='2026-11-30T12:34:56.123456+00:00';
 const record=JSON.stringify({resolution_s:60,bucket:at,sample_count:1,cpu_min:0,cpu_max:1,cpu_sum:1,cpu_count:1,mem_available_min:0,mem_available_max:0,mem_available_sum:0,mem_available_count:1,temp_min:null,temp_max:null,temp_sum:null,temp_count:0,rx_bytes:0,tx_bytes:0,coverage_s:1,rx_delta_count:1,tx_delta_count:1});
 const check=(literal:string)=>archivePageSchema.safeParse({archive_id:randomUUID(),section:'rollups',page:0,rows:[{at,record:record.replace('"rx_bytes":0','"rx_bytes":'+literal)}]});
 for(const literal of ['1e9999','-1e9999'])expect(check(literal).success).toBe(false);
 for(const literal of ['9007199254740993','123.2500','"NaN"','"Infinity"','"-Infinity"']){
  const accepted=check(literal);expect(accepted.success).toBe(true);
  if(accepted.success)expect(accepted.data.rows[0]).toEqual({at,record:record.replace('"rx_bytes":0','"rx_bytes":'+literal)});
 }
});
