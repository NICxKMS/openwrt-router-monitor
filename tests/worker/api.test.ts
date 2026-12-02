import { describe, it, expect, vi } from 'vitest';
import { createApp } from '../../apps/worker/src/app';
import { sha256 } from '../../apps/worker/src/security';
import {applySupabaseAuth} from '../../apps/worker/src/db';
import {Database} from '../../apps/worker/src/db';

const env={SUPABASE_URL:'https://project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'server-secret',APP_ORIGIN:'https://router.nicx.me'};
const batch={schema_version:1,device_id:'00000000-0000-4000-8000-000000000001',boot_id:'00000000-0000-4000-8000-000000000002',batch_id:'00000000-0000-4000-8000-000000000003',sent_at:null,clock_synced:false,samples:[],logs:[]};
const token='nxd_'+'a'.repeat(64);
const request=(path:string,body:unknown,auth=token,origin?:string)=>new Request('https://router.nicx.me'+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth,...(origin?{Origin:origin}:{})},body:JSON.stringify(body)});
describe('private API',()=>{
  it.each([true,false,null])('preserves explicit diagnostic receipt %s independently of accepted metrics',async(receipt)=>{
    const r=await createApp(async()=>Response.json({accepted:true,duplicate:true,config:{},diagnostics_accepted:receipt,diagnostics_request_id:batch.batch_id,diagnostics_reason:receipt===false?'storage_budget':undefined})).fetch(request('/api/v1/telemetry',batch),env);
    expect(r.status).toBe(200);const body=await r.json() as any;
    expect(body.diagnostics_accepted).toBe(receipt);
    expect(body.diagnostics_request_id).toBe(batch.batch_id);
    if(receipt===false)expect(body.diagnostics_reason).toBe('storage_budget');
  });
  it('passes compact memory markers through ingestion and rejects missing gauges',async()=>{
    const sample={seq:1,uptime_s:10,observed_at:null,cpu_pct:null,load1:0,mem_total_kb:444272,mem_available_kb:180000,mem_free_kb:0,cached_kb:70000,slab_kb:40000,sreclaimable_kb:10000,sunreclaim_kb:30000,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null,detail:{meminfo:{_from_sample_columns:true}}};
    const fetcher=vi.fn(async (_input:RequestInfo|URL,init?:RequestInit)=>{
      expect(JSON.parse(String(init?.body)).p_batch.samples[0]).toEqual(sample);
      return Response.json({accepted:true,config:{}});
    });
    const app=createApp(fetcher);
    expect((await app.fetch(request('/api/v1/telemetry',{...batch,samples:[sample]}),env)).status).toBe(200);
    expect((await app.fetch(request('/api/v1/telemetry',{...batch,samples:[{...sample,mem_free_kb:undefined}]}),env)).status).toBe(400);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('accepts Qualcomm hardware snapshots and preserves exact counter strings through sanitization',async()=>{
    const diagnostics={kind:'edma',request_id:batch.batch_id,snapshot:{started_uptime_s:10,finished_uptime_s:12,sources:{rx_ring_stats:{status:'observed',total_rows:1,rows:[{scope:'rxfill',index:4,counters:{alloc_failed:'18446744073709551615',page_alloc_failed:'0'}}]},err_stats:{status:'unavailable',rows:[]}}}};
    const fetcher=vi.fn(async (_input:RequestInfo|URL,init?:RequestInit)=>{
      const rpc=JSON.parse(String(init?.body));
      expect(rpc.p_batch.diagnostics).toEqual(diagnostics);
      return Response.json({accepted:true,config:{},diagnostics_accepted:true,diagnostics_request_id:batch.batch_id});
    });
    const response=await createApp(fetcher).fetch(request('/api/v1/telemetry',{...batch,diagnostics}),env);
    expect(response.status).toBe(200);
    expect((await response.json() as any).diagnostics_accepted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('does not invent a diagnostic receipt for older backend responses',async()=>{
    const r=await createApp(async()=>Response.json({accepted:true,config:{}})).fetch(request('/api/v1/telemetry',batch),env);
    expect((await r.json() as any).diagnostics_accepted).toBeNull();
  });
  it('does not bind the native fetch function to the Database instance',async()=>{
    const db=new Database(env,async function(this:unknown){expect(this).toBeUndefined();return Response.json({ok:true});});
    await expect(db.rpc('fixture')).resolves.toEqual({ok:true});
  });
  it('allows an explicitly enabled local database without permitting insecure hosted origins', async () => {
    const fetcher = vi.fn(async () => Response.json({ok: true}));
    const local = {...env, APP_ORIGIN: 'http://127.0.0.1:5174', SUPABASE_URL: 'http://127.0.0.1:54321'};
    await expect(new Database(local, fetcher).rpc('fixture')).rejects.toMatchObject({status: 503});
    await expect(new Database({...local, DEV_LOOPBACK_SUPABASE: '1'}, fetcher).rpc('fixture')).resolves.toEqual({ok: true});
    await expect(new Database({...local, DEV_LOOPBACK_SUPABASE: '1', SUPABASE_URL: 'http://example.test:54321'}, fetcher)
      .rpc('fixture')).rejects.toMatchObject({status: 503});
    await expect(new Database({...local, DEV_LOOPBACK_SUPABASE: '1', APP_ORIGIN: env.APP_ORIGIN}, fetcher)
      .rpc('fixture')).rejects.toMatchObject({status: 503});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('uses Worker-supported manual redirects and refuses to follow privileged requests',async()=>{
    let mode:RequestRedirect|undefined;
    const db=new Database(env,async(_input,options)=>{mode=options?.redirect;return new Response(null,{status:302,headers:{Location:'https://untrusted.example'}});});
    await expect(db.rpc('fixture')).rejects.toMatchObject({status:503});
    expect(mode).toBe('manual');
  });
  it('sends modern secret keys only as apikey and preserves user JWT authentication',()=>{
    const modern={...env,SUPABASE_SECRET_KEY:'sb_secret_fixture_backend_only'};
    const headers=new Headers();applySupabaseAuth(headers,modern);
    expect(headers.get('apikey')).toBe(modern.SUPABASE_SECRET_KEY);expect(headers.has('Authorization')).toBe(false);
    applySupabaseAuth(headers,modern,'user.jwt.signature');expect(headers.get('Authorization')).toBe('Bearer user.jwt.signature');
  });
  it('keeps public health minimal',async()=>{const fetcher=vi.fn();const r=await createApp(fetcher).fetch(new Request('https://router.nicx.me/api/v1/health'),env);expect(r.status).toBe(200);expect(await r.json()).toEqual({ok:true,schema_version:1});expect(fetcher).not.toHaveBeenCalled();});
  it('does not send secrets to invalid or foreign requests',async()=>{const fetcher=vi.fn();const app=createApp(fetcher);expect((await app.fetch(request('/api/v1/telemetry',batch,'bad'),env)).status).toBe(401);expect((await app.fetch(request('/api/v1/telemetry',batch,token,'https://evil.test'),env)).status).toBe(403);expect(fetcher).not.toHaveBeenCalled();});
  it('accepts only explicit Preview origins, never Production or arbitrary origins in Preview',async()=>{
    const app=createApp(vi.fn());
    const beta={...env,APP_ORIGIN:'https://beta.router.nicx.me',PREVIEW_FALLBACK_ORIGIN:'https://beta-nicx-router-monitor.nicx.workers.dev'};
    for(const origin of [beta.APP_ORIGIN,beta.PREVIEW_FALLBACK_ORIGIN]){
      const response=await app.fetch(new Request(origin+'/api/v1/health',{headers:{Origin:origin}}),beta);
      expect(response.status).toBe(200);expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    }
    for(const origin of [env.APP_ORIGIN,'https://other.router.nicx.me','https://evil.test']){
      expect((await app.fetch(new Request(beta.APP_ORIGIN+'/api/v1/health',{headers:{Origin:origin}}),beta)).status).toBe(403);
    }
    expect((await app.fetch(new Request(env.APP_ORIGIN+'/api/v1/health',{headers:{Origin:beta.APP_ORIGIN}}),env)).status).toBe(403);
  });
  it('hashes credentials and uses one transactional ingestion call',async()=>{let sent:any;const fetcher=vi.fn(async (_url:any,options:any)=>{sent=JSON.parse(options.body);return Response.json({accepted:true,duplicate:false,config:{sample_interval:10}});});const r=await createApp(fetcher).fetch(request('/api/v1/telemetry',batch),env);expect(r.status).toBe(200);expect(sent.p_token_hash).toBe(await sha256(token));expect(JSON.stringify(sent)).not.toContain(token);expect(fetcher).toHaveBeenCalledTimes(1);expect(r.headers.get('Cache-Control')).toBe('no-store');});
  it('negotiates lossless gzip telemetry and preserves the canonical ingestion body',async()=>{
    const payload={...batch,logs:[{seq:1,uptime_s:10,observed_at:null,severity:5,service:'fixture',message:'test message',count:1}]};
    const received:unknown[]=[];
    const fetcher=vi.fn(async (_url:RequestInfo|URL,options?:RequestInit)=>{
      received.push(JSON.parse(String(options?.body)));return Response.json({accepted:true,config:{}});
    });
    const app=createApp(fetcher);
    const plain=await app.fetch(request('/api/v1/telemetry',payload),env);
    expect((await plain.json() as any).telemetry_encoding).toBe('gzip');
    const gz=await new Response(new Blob([JSON.stringify(payload)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    const compressed=new Request('https://router.nicx.me/api/v1/telemetry',{method:'POST',headers:{'Content-Type':'application/gzip',Authorization:'Bearer '+token},body:gz});
    expect((await app.fetch(compressed,env)).status).toBe(200);
    expect(received[1]).toEqual(received[0]);
  });
  it('uses the packed internal RPC only for worthwhile savings, preserving exact counter strings',async()=>{
    const modes={user:10,nice:0,system:5,idle:85,iowait:0,irq:0,softirq:0,steal:0,guest:0,guest_nice:0};
    const iface={name:'wan',role:'wan',rx_bytes:'18446744073709551615',tx_bytes:'000001',rx_delta:0,tx_delta:5,elapsed_s:10,reset:false};
    const sample={seq:1,uptime_s:10,observed_at:null,cpu_pct:15,load1:null,mem_total_kb:444272,mem_available_kb:100000,temp_c:null,rx_bytes_delta:0,tx_bytes_delta:5,elapsed_s:10,interfaces:[iface],detail:{cpu:{modes,window_s:10},cpu_uptime_s:10,fixture:'x'.repeat(120)}};
    const payload={...batch,samples:Array.from({length:12},(_,i)=>({...sample,seq:i+1,uptime_s:(i+1)*10}))};
    const fetcher=vi.fn(async(input:RequestInfo|URL,options?:RequestInit)=>{
      expect(String(input)).toMatch(/ingest_packed_batch$/);
      const sent=JSON.parse(String(options?.body)).p_batch;
      expect(sent.samples[0].interfaces).toEqual([['i1',...Object.values(iface)]]);
      expect(sent.samples[0].detail.cpu.modes).toEqual(['m1',...Object.values(modes)]);
      expect(JSON.stringify(sent).length).toBeLessThan(JSON.stringify(payload).length*0.95);
      return Response.json({accepted:true,config:{}});
    });
    expect((await createApp(fetcher).fetch(request('/api/v1/telemetry',payload),env)).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects reserved CPU storage tags in canonical router telemetry',async()=>{
    const fetcher=vi.fn();
    const sample={seq:1,uptime_s:10,observed_at:null,cpu_pct:15,load1:null,mem_total_kb:444272,mem_available_kb:100000,temp_c:null,rx_bytes_delta:0,tx_bytes_delta:5,elapsed_s:10,detail:{cpu:{modes:['m1',0,0,0,100,0,0,0,0,0,0]}}};
    expect((await createApp(fetcher).fetch(request('/api/v1/telemetry',{...batch,samples:[sample]}),env)).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('bounds gzip input and expansion, rejects invalid streams and limits gzip to telemetry',async()=>{
    const fetcher=vi.fn(),app=createApp(fetcher);
    const gzip=async (value:string)=>new Response(new Blob([value]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    const send=(body:ArrayBuffer,path='/api/v1/telemetry',headers:Record<string,string>={})=>app.fetch(new Request('https://router.nicx.me'+path,{method:'POST',headers:{'Content-Type':'application/gzip',Authorization:'Bearer '+token,...headers},body}),env);
    expect((await send(await gzip('x'.repeat(100000)))).status).toBe(413);
    expect((await send(new ArrayBuffer(100000))).status).toBe(413);
    expect((await send(new ArrayBuffer(20))).status).toBe(400);
    const valid=await gzip(JSON.stringify(batch));
    expect((await send(valid.slice(0,-6))).status).toBe(400);
    expect((await send(valid,'/api/v1/devices/enroll')).status).toBe(415);
    expect((await send(valid,'/api/v1/telemetry',{'Content-Encoding':'gzip'})).status).toBe(415);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('rejects oversized streaming bodies without trusting content length',async()=>{const r=await createApp(vi.fn()).fetch(request('/api/v1/telemetry',{...batch,extra:'x'.repeat(100000)}),env);expect(r.status).toBe(413);});
  it('sanitizes logs and rejects arbitrary remote commands',async()=>{let sent:any;const fetcher=vi.fn(async(_u:any,o:any)=>{sent=JSON.parse(o.body);return Response.json({accepted:true,duplicate:false,config:{}});});const log={seq:1,uptime_s:1,observed_at:null,severity:3,service:'test',message:'password=secret 192.168.1.1',count:1};expect((await createApp(fetcher).fetch(request('/api/v1/telemetry',{...batch,logs:[log]}),env)).status).toBe(200);expect(sent.p_batch.logs[0].message).not.toContain('secret');expect(sent.p_batch.logs[0].message).not.toContain('192.168');});
  it('retries a conflicting settings save while preserving the concurrent settings',async()=>{
    const owner='00000000-0000-4000-8000-000000000009';
    let stored={diagnostics_enabled:true,upload_interval:30,wifi_interval:900};
    let writes=0;
    const app=createApp(async (input,options)=>{
      const url=new URL(String(input));
      if(url.pathname==='/auth/v1/user')return Response.json({id:owner});
      expect(url.pathname).toBe('/rest/v1/devices');
      expect(url.searchParams.get('owner_id')).toBe('eq.'+owner);
      expect(url.searchParams.get('id')).toBe('eq.'+batch.device_id);
      if(options?.method!=='PATCH')return Response.json([{id:batch.device_id,config:stored}]);
      writes++;
      if(writes===1)stored={...stored,diagnostics_enabled:false};
      const previous=JSON.parse(url.searchParams.get('config')!.slice(3));
      expect(new Headers(options.headers).get('Prefer')).toBe('return=representation');
      if(JSON.stringify(previous)!==JSON.stringify(stored))return Response.json([]);
      stored=JSON.parse(String(options.body)).config;
      return Response.json([{id:batch.device_id}]);
    });
    const response=await app.fetch(request('/api/v1/devices/'+batch.device_id+'/config',{upload_interval:60},'user.jwt.fixture-signature'),env);
    expect(response.status).toBe(200);
    expect(writes).toBe(2);
    expect(stored).toEqual({diagnostics_enabled:false,upload_interval:60,wifi_interval:900});
  });
  it('rejects obsolete stored configuration until the offline migration has been run',async()=>{
    const app=createApp(async()=>Response.json({device_id:batch.device_id,config:{wifi_interval:1200,process_interval:2400,diagnostics_enabled:true}}));
    const response=await app.fetch(new Request('https://router.nicx.me/api/v1/device/config',{headers:{Authorization:'Bearer '+token}}),env);
    expect(response.status).toBe(400);
  });
  it('maps backend rate limits and fails closed on backend failures',async()=>{let app=createApp(async()=>Response.json({message:'rate_limited',code:'P0001'},{status:400}));expect((await app.fetch(request('/api/v1/telemetry',batch),env)).status).toBe(429);app=createApp(async()=>new Response('database secret',{status:503}));const r=await app.fetch(request('/api/v1/telemetry',batch),env);expect(r.status).toBe(503);expect(await r.text()).not.toContain('database secret');});
  it('never accepts device token as owner session',async()=>{const fetcher=vi.fn();expect((await createApp(fetcher).fetch(request('/api/v1/enrollment',{name:'home'}),env)).status).toBe(401);expect(fetcher).not.toHaveBeenCalled();});
  it('rejects unsupported schema without database calls',async()=>{const fetcher=vi.fn();expect((await createApp(fetcher).fetch(request('/api/v1/telemetry',{...batch,schema_version:2}),env)).status).toBe(400);expect(fetcher).not.toHaveBeenCalled();});
  it('never leaks token from upstream exceptions',async()=>{const r=await createApp(async()=>{throw new Error(token);}).fetch(request('/api/v1/telemetry',batch),env);expect(r.status).toBe(503);expect(await r.text()).not.toContain(token);});
});

it('changes cloud-only notification preference through the owner-scoped RPC, never agent config',async()=>{
 const owner='00000000-0000-4000-8000-000000000005';
 const fetcher=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
   const url=new URL(String(input));
   if(url.pathname==='/auth/v1/user')return Response.json({id:owner});
   if(url.pathname==='/rest/v1/devices'){
     expect(url.searchParams.get('owner_id')).toBe('eq.'+owner);
     return Response.json([{id:batch.device_id,config:{sample_interval:10}}]);
   }
   expect(url.pathname).toBe('/rest/v1/rpc/set_notification_preference');
   expect(JSON.parse(String(init?.body))).toEqual({p_device_id:batch.device_id,p_owner:owner,p_enabled:true});
   return Response.json({enabled:true});
 });
 const path='/api/v1/devices/'+batch.device_id+'/notifications';
 const app=createApp(fetcher);
 const result=await app.fetch(request(path,{enabled:true},'user.jwt.fixture-signature'),env);
 expect(result.status).toBe(200);
 expect(await result.json()).toEqual({enabled:true});
 expect(fetcher).toHaveBeenCalledTimes(3);
 const beta=await app.fetch(request(path,{enabled:true},'user.jwt.fixture-signature'),{...env,PREVIEW_FALLBACK_ORIGIN:'https://beta.example.workers.dev'});
 expect(beta.status).toBe(403);
 expect(fetcher).toHaveBeenCalledTimes(3);
});
