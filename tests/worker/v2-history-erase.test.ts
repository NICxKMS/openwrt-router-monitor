import {describe,it,expect,vi} from 'vitest';
import {createApp} from '../../apps/worker/src/app';
import type {Fetcher} from '../../apps/worker/src/db';
const env={SUPABASE_URL:'https://project.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_fixture',APP_ORIGIN:'https://router.nicx.me',EXPERIMENTAL_V2:'1'};
const id='10000000-0000-4000-8000-000000000001',owner='10000000-0000-4000-8000-000000000002',challenge='10000000-0000-4000-8000-000000000003';
const auth='fixture.owner.session.jwt',revision='9007199254740993';
function request(path:string,body:unknown,token=auth){return new Request('https://router.nicx.me/api/v2/devices/'+id+'/'+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});}
describe('V2 history erase gateway',()=>{
 it('binds owner and route device to a scoped prepared intent',async()=>{
  const intent={scope:'history',device_id:id,challenge,revision,expires_at:'2026-12-02T00:00:00Z'};
  const f=vi.fn<Fetcher>(async(url,init)=>{
   if(String(url).endsWith('/auth/v1/user'))return Response.json({id:owner});
   expect(String(url)).toMatch(/\/rpc\/prepare_history_erase$/);
   expect(JSON.parse(String(init?.body))).toEqual({p_owner:owner,p_device:id});
   expect(new Headers(init?.headers).get('Content-Profile')).toBe('monitor_v2');
   return Response.json(intent);
  });
  const app=createApp(f);
  expect((await app.fetch(request('prepare-history-erase',{},'nxd_'+'a'.repeat(64)),env)).status).toBe(401);
  expect(f).not.toHaveBeenCalled();
  const r=await app.fetch(request('prepare-history-erase',{}),env);
  expect(r.status).toBe(200);expect(await r.json()).toEqual(intent);
 });
 it('requires explicit matching confirmation, exact revision and verified response identity',async()=>{
  const f=vi.fn<Fetcher>(async(url,init)=>{
   if(String(url).endsWith('/auth/v1/user'))return Response.json({id:owner});
   expect(String(url)).toMatch(/\/rpc\/confirm_history_erase$/);
   expect(JSON.parse(String(init?.body))).toEqual({p_owner:owner,p_device:id,p_challenge:challenge,p_expected:revision});
   return Response.json({ok:true,device_id:id,scope:'history',retention_epoch:revision});
  });
  const app=createApp(f),body={scope:'history',challenge,expected_revision:revision,confirmation:id};
  expect((await app.fetch(request('erase-history',{...body,scope:'device'}),env)).status).toBe(400);
  expect((await app.fetch(request('erase-history',{...body,confirmation:owner}),env)).status).toBe(400);
  expect((await app.fetch(request('erase-history',{...body,expected_revision:1}),env)).status).toBe(400);
  expect(f.mock.calls.filter(c=>String(c[0]).includes('/rpc/'))).toHaveLength(0);
  const r=await app.fetch(request('erase-history',body),env);
  expect(r.status).toBe(200);expect(await r.json()).toEqual({ok:true,device_id:id,scope:'history',retention_epoch:revision});
  f.mockImplementation(async url=>String(url).endsWith('/auth/v1/user')?Response.json({id:owner}):Response.json({ok:true,device_id:owner}));
  expect((await app.fetch(request('erase-history',body),env)).status).toBe(503);
 });
 it('preserves stale confirmation and cross-owner failure without claiming deletion',async()=>{
  for(const [code,status] of [['40001',409],['42501',403]] as const){
   const f:Fetcher=async url=>String(url).endsWith('/auth/v1/user')?Response.json({id:owner}):Response.json({code,message:'fixture refusal'},{status:400});
   expect((await createApp(f).fetch(request('erase-history',{scope:'history',challenge,expected_revision:revision,confirmation:id}),env)).status).toBe(status);
  }
 });
});
