import {describe,it,expect,vi} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {createApp} from '../../apps/worker/src/app';
import type {Fetcher,Env} from '../../apps/worker/src/db';
import {archiveManifestReplySchema,archivePageReplySchema,archiveManifestSchema,archivePageSchema,verifyArchiveContent,maxArchiveBytes} from '../../packages/shared/src/v2/archive';

const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const encode=(x:unknown)=>JSON.stringify(x)+'\n';
const env:Env={SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_fixture',APP_ORIGIN:'https://fixture.invalid',EXPERIMENTAL_V2:'1'};
function fixture(lineage='effective_zone_history_imports_day31'){
 const owner=randomUUID(),device=randomUUID(),source=randomUUID(),archive=randomUUID();
 const row={day:'2026-11-30',interface_name:'eth0',role:'wan',rx_bytes:'9007199254740993',tx_bytes:'0',coverage_s:null,
  cutover_at:'2026-12-01 08:03:49.967341+00',recovered_rx_bytes:'9007199254741016',recovered_tx_bytes:'123.25',rx_adjustment:'-23',tx_adjustment:'-123.25'};
 const data={archive_id:archive,section:'historical_imports',page:0,rows:[row]};
 const page=encode(data);
 const absent={state:'present',rows:0,pages:[]};
 const manifest=encode({version:1,archive_id:archive,owner_id:owner,device_id:source,frozen_at:'2026-12-02T08:03:49.998633+00:00',
  source_lineage:lineage,billing_timezone:'Asia/Kolkata',billing_day:8,
  billing_source_policy:{lineage,raw_day:'8',raw_quota:'250',raw_zone:'Asia/Kolkata'},
  precision:'original_v1_rows_separate_from_v2_no_automatic_sum',sections:{daily:absent,buckets:absent,diagnostics:absent,
   historical_imports:{state:'present',rows:1,pages:[{page:0,rows:1,bytes:Buffer.byteLength(page),sha256:hash(page)}]}}});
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
 const path='/api/v2/devices/'+device+'/legacy-archive',suffix='/'+archive+'/historical_imports/0?manifest_sha256='+association.manifest_sha256;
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
 it('does not mount archive reads on disabled V2 or V1 routes',async()=>{
  const x=fixture(),headers={Authorization:'Bearer fixture.owner.session.jwt'};
  expect((await x.app.fetch(new Request('https://fixture.invalid'+x.path,{headers}),{...env,EXPERIMENTAL_V2:'0'})).status).toBe(404);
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
