import {describe,it,expect,vi} from 'vitest';
import {createApp} from '../../apps/worker/src/app';
import {Database,type Env,type Fetcher} from '../../apps/worker/src/db';
import {hostedEnvironments as channels} from '../../apps/worker/src/environment';
import {runScheduled} from '../../apps/worker/src/scheduled';
import {sha256} from '../../apps/worker/src/security';

const prod:Env={APP_ORIGIN:channels.production.origin,SUPABASE_URL:channels.production.backend,SUPABASE_SECRET_KEY:'sb_secret_mock_production'};
const beta:Env={APP_ORIGIN:channels.beta.origin,SUPABASE_URL:channels.beta.backend,PREVIEW_FALLBACK_ORIGIN:channels.beta.fallback,SUPABASE_SECRET_KEY:'sb_secret_mock_beta'};
const device='00000000-0000-4000-8000-000000000001';
const betaToken='nxd_'+'a'.repeat(64),prodToken='nxd_'+'b'.repeat(64);
const endpoint=(env:Env,path:string)=>env.APP_ORIGIN+'/api/v2/'+path;

describe('release environment boundary; fake fetch only',()=>{
 it('identifies each exact environment without querying a backend',async()=>{
  const fetcher=vi.fn<Fetcher>(),app=createApp(fetcher);
  for(const [environment,env] of [['beta',beta],['production',prod]] as const){
   const r=await app.fetch(new Request(endpoint(env,'environment')),env);
   expect(r.status).toBe(200);
   expect(await r.json()).toEqual({schema_version:2,environment});
   expect(r.headers.get('Cache-Control')).toBe('no-store');
  }
  const fallback=await app.fetch(new Request(channels.beta.fallback+'/api/v2/environment'),beta);
  expect(await fallback.json()).toEqual({schema_version:2,environment:'beta'});
  expect(fetcher).not.toHaveBeenCalled();
 });
 it('refuses swapped project bindings, fallback misconfiguration, wrong host and missing key',async()=>{
  const f=vi.fn<Fetcher>(),app=createApp(f);
  for(const env of [
   {...beta,SUPABASE_URL:prod.SUPABASE_URL},
   {...prod,SUPABASE_URL:beta.SUPABASE_URL},
   {...beta,PREVIEW_FALLBACK_ORIGIN:undefined},
   {...prod,PREVIEW_FALLBACK_ORIGIN:beta.PREVIEW_FALLBACK_ORIGIN},
   {...beta,SUPABASE_URL:beta.SUPABASE_URL+'/other'},
   {...prod,SUPABASE_SECRET_KEY:undefined},
  ]){
   expect((await app.fetch(new Request(endpoint(env,'environment')),env)).status).toBe(503);
   await expect(new Database(env,f).v2Rpc('maintenance',{})).rejects.toMatchObject({status:503});
  }
  for(const [env,wrong] of [[prod,beta],[beta,prod]] as const){
   const r=await app.fetch(new Request(endpoint(wrong,'credential-check'),{method:'POST',headers:{Authorization:'Bearer '+betaToken},body:JSON.stringify({device_id:device})}),env);
   expect(r.status).toBe(403);
  }
  expect(f).not.toHaveBeenCalled();
 });
 it('only checks a bound credential in the exact destination project; same UUID, isolated hashes',async()=>{
  const f=vi.fn<Fetcher>(async(input,init)=>{
   const u=new URL(String(input));
   const isBeta=u.origin===beta.SUPABASE_URL;
   expect(u.origin).toBe(isBeta?beta.SUPABASE_URL:prod.SUPABASE_URL);
   const h=new Headers(init?.headers);
   expect(h.get('apikey')).toBe(isBeta?beta.SUPABASE_SECRET_KEY:prod.SUPABASE_SECRET_KEY);
   expect(h.has('Authorization')).toBe(false);
   const body=JSON.parse(String(init?.body));
   expect(body.p_device).toBe(device);
   return body.p_hash===await sha256(isBeta?betaToken:prodToken)?
    Response.json({ok:true,protocol_version:2}):Response.json({message:'invalid credential'},{status:401});
  });
  const app=createApp(f);
  for(const [env,good,bad] of [[beta,betaToken,prodToken],[prod,prodToken,betaToken]] as const){
   const request=(t:string)=>new Request(endpoint(env,'credential-check'),{method:'POST',headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},body:JSON.stringify({device_id:device})});
   expect((await app.fetch(request(good),env)).status).toBe(200);
   expect((await app.fetch(request(bad),env)).status).toBe(401);
  }
  expect(f).toHaveBeenCalledTimes(4);
 });
 it('does not invoke Worker scheduled or Telegram transport in Beta even when injected',async()=>{
  const fetcher=vi.fn<Fetcher>(),send=vi.fn();
  await runScheduled({...beta,V2_TELEGRAM_ENABLED:'1'},fetcher,{ownerId:device,send});
  expect(fetcher).not.toHaveBeenCalled();expect(send).not.toHaveBeenCalled();
  await expect(runScheduled({...prod,SUPABASE_URL:beta.SUPABASE_URL},fetcher)).rejects.toMatchObject({status:503});
  expect(fetcher).not.toHaveBeenCalled();
 });
});
