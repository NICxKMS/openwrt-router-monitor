import {it,expect,vi} from 'vitest';
import {Database,applySupabaseAuth,type Env,type Fetcher} from '../../apps/worker/src/db';
const env:Env={SUPABASE_URL:'https://whpnjrdsksgmtzgvaepx.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_fixture',APP_ORIGIN:'https://router.nicx.me'};

it('uses the selected schema for privileged V2 calls without binding fetch or disclosing backend keys as bearer tokens',async()=>{
 const f=vi.fn<Fetcher>(async function(this:unknown,input,init){
  expect(this).toBeUndefined();
  expect(String(input)).toBe(env.SUPABASE_URL+'/rest/v1/rpc/maintenance');
  const headers=new Headers(init?.headers);
  expect(headers.get('Content-Profile')).toBe('monitor_v2');
  expect(headers.get('Accept-Profile')).toBe('monitor_v2');
  expect(headers.get('apikey')).toBe(env.SUPABASE_SECRET_KEY);
  expect(headers.get('Authorization')).toBeNull();
  expect(init?.redirect).toBe('manual');
  return Response.json({busy:false});
 });
 expect(await new Database(env,f).v2Rpc('maintenance',{})).toEqual({busy:false});
 expect(f).toHaveBeenCalledTimes(1);
 const h=new Headers();
 applySupabaseAuth(h,env,'fixture.owner.session.jwt');
 expect(h.get('Authorization')).toBe('Bearer fixture.owner.session.jwt');
 expect(h.get('apikey')).toBe(env.SUPABASE_SECRET_KEY);
});
it('requires HTTPS or the explicit loopback development exception',async()=>{
 const f=vi.fn<Fetcher>(async()=>Response.json({busy:false}));
 const local={...env,SUPABASE_URL:'http://127.0.0.1:54321',APP_ORIGIN:'http://127.0.0.1:5174'};
 for(const bad of [local,{...local,DEV_LOOPBACK_SUPABASE:'1',SUPABASE_URL:'http://fixture.invalid:54321'},
  {...local,DEV_LOOPBACK_SUPABASE:'1',APP_ORIGIN:env.APP_ORIGIN},
  {...env,SUPABASE_URL:'https://whpnjrdsksgmtzgvaepx.supabase.co',SUPABASE_SECRET_KEY:undefined}]){
  await expect(new Database(bad,f).v2Rpc('maintenance',{})).rejects.toMatchObject({status:503});
 }
 expect(f).not.toHaveBeenCalled();
 await expect(new Database({...local,DEV_LOOPBACK_SUPABASE:'1'},f).v2Rpc('maintenance',{})).resolves.toEqual({busy:false});
 expect(f).toHaveBeenCalledTimes(1);
});
it('never follows redirected V2 RPCs and preserves owner JWT on owner reads',async()=>{
 const f=vi.fn<Fetcher>(async()=>new Response(null,{status:302,headers:{Location:'https://foreign.invalid'}}));
 await expect(new Database(env,f).v2Rpc('diagnostic_status',{p_device:'fixture'},'fixture.owner.session.jwt')).rejects.toMatchObject({status:503});
 expect(f).toHaveBeenCalledTimes(1);
 const [input,init]=f.mock.calls[0];
 expect(init?.redirect).toBe('manual');
 expect(String(input)).toBe(env.SUPABASE_URL+'/rest/v1/rpc/diagnostic_status');
 expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture.owner.session.jwt');
});
it('never accepts a router credential as an owner session',async()=>{
 const f=vi.fn<Fetcher>();
 for(const token of ['nxd_'+'a'.repeat(64),'nxe_'+'b'.repeat(64)])
  await expect(new Database(env,f).user(token)).rejects.toMatchObject({status:401});
 expect(f).not.toHaveBeenCalled();
});

it('rejects obsolete or malformed backend keys before any transport call',async()=>{
 const f=vi.fn<Fetcher>();
 const legacyOnly={...env,SUPABASE_SECRET_KEY:undefined,SUPABASE_SERVICE_ROLE_KEY:'fixture.legacy.jwt'};
 for(const bad of [legacyOnly,{...env,SUPABASE_SECRET_KEY:'fixture.legacy.jwt'},
  {...env,SUPABASE_SECRET_KEY:'sb_publishable_fixture'},{...env,SUPABASE_SECRET_KEY:'sb_secret_'},
  {...env,SUPABASE_SECRET_KEY:'sb_secret_fixture '}]){
   await expect(new Database(bad,f).v2Rpc('maintenance',{})).rejects.toMatchObject({status:503});
   await expect(new Database(bad,f).user('fixture.owner.session.jwt')).rejects.toMatchObject({status:503});
 }
 expect(f).not.toHaveBeenCalled();
 const h=new Headers({Authorization:'Bearer stale-fixture'});
 applySupabaseAuth(h,{...legacyOnly,SUPABASE_SECRET_KEY:'sb_secret_fixture'});
 expect(h.get('apikey')).toBe('sb_secret_fixture');
 expect(h.get('Authorization')).toBeNull();
});
