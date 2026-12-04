import {it,expect,vi} from 'vitest';
import {runScheduled} from '../../apps/worker/src/scheduled';
const env={SUPABASE_URL:'https://whpnjrdsksgmtzgvaepx.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_fixture',APP_ORIGIN:'https://router.nicx.me'};

// Selected runtime scheduler assertions. Transitional mixed scheduling
// remains pinned and runnable through historical-fixtures.mjs.
it('V2-only cutover scheduler never touches legacy RPCs or old storage',async()=>{
 const calls:string[]=[];
 const owner='00000000-0000-4000-8000-000000000001';
 const transport={ownerId:owner,send:async()=>{throw new Error('unexpected send');}};
 const legacy={...env,TELEGRAM_BOT_TOKEN:'legacy',TELEGRAM_CHAT_ID:'123',TELEGRAM_OWNER_ID:'old'};
 await runScheduled(legacy,async(input,options)=>{
   const path=new URL(String(input)).pathname;
   expect(new Headers(options?.headers).get('Content-Profile')).toBe('monitor_v2');
   calls.push(path);
   return Response.json(path.endsWith('claim_notifications')?[]:{busy:false});
 },transport);
 expect(calls).toEqual(['/rest/v1/rpc/maintenance','/rest/v1/rpc/claim_notifications']);
});

it('reports maintenance failure without claiming when notifications are disabled',async()=>{
 const fetcher=vi.fn(async()=>Response.json({code:'PGRST202'},{status:404}));
 await expect(runScheduled(env,fetcher)).rejects.toThrow();
 expect(fetcher).toHaveBeenCalledTimes(1);
});


it('drains authorized notifications despite maintenance failure and still reports the first failure',async()=>{
 const calls:string[]=[];
 const row={device_id:crypto.randomUUID(),incident_id:crypto.randomUUID(),event:'opened',lease_id:crypto.randomUUID(),attempts:1,metric:'cpu',value:90,created_at:'2026-12-01T00:00:00Z'};
 const send=vi.fn(async()=>{calls.push('send');return 'accepted' as const;});
 const fetcher:Parameters<typeof runScheduled>[1]=async(input,init)=>{
  const name=new URL(String(input)).pathname.split('/').at(-1)!;
  calls.push(name);
  expect(new Headers(init?.headers).get('Content-Profile')).toBe('monitor_v2');
  if(name==='maintenance')return Response.json({code:'PGRST202'},{status:404});
  if(name==='claim_notifications')return Response.json([row]);
  if(name==='authorize_notification')return Response.json(true);
  expect(name).toBe('finish_notification');
  expect(JSON.parse(String(init?.body)).p_ok).toBe(true);
  return Response.json(true);
 };
 await expect(runScheduled(env,fetcher,{ownerId:crypto.randomUUID(),send})).rejects.toThrow('backend_rpc_unavailable');
 expect(calls).toEqual(['maintenance','claim_notifications','authorize_notification','send','finish_notification']);
 expect(send).toHaveBeenCalledTimes(1);
});

it('preserves the first failure when both steps fail and never sends after a failed claim',async()=>{
 const calls:string[]=[],send=vi.fn();
 const log=vi.spyOn(console,'warn').mockImplementation(()=>{});
 try{
  await expect(runScheduled(env,async(input)=>{
   const name=new URL(String(input)).pathname.split('/').at(-1)!;calls.push(name);
   return name==='maintenance'?Response.json({code:'PGRST202'},{status:404}):Response.json({code:'42501'},{status:403});
  },{ownerId:crypto.randomUUID(),send})).rejects.toThrow('backend_rpc_unavailable');
  expect(calls).toEqual(['maintenance','claim_notifications']);
  expect(send).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith(JSON.stringify({event:'v2_notification_drain_failed_after_maintenance'}));
 }finally{log.mockRestore();}
});

it('reports a notification claim failure after successful maintenance',async()=>{
 const send=vi.fn();
 await expect(runScheduled(env,async(input)=>String(input).endsWith('/maintenance')?Response.json({busy:false}):Response.json({code:'42501'},{status:403}),{ownerId:crypto.randomUUID(),send})).rejects.toThrow('forbidden');
 expect(send).not.toHaveBeenCalled();
});

it('V2-only mode uses eight external requests at full two-item notification capacity',async()=>{
 const owner=crypto.randomUUID();
 const rows=Array.from({length:2},()=>({device_id:crypto.randomUUID(),incident_id:crypto.randomUUID(),
  event:'opened',lease_id:crypto.randomUUID(),attempts:1,metric:'cpu',value:90,created_at:'2026-12-01T00:00:00Z'}));
 let dbCalls=0,providerCalls=0;
 await runScheduled({...env},async(input,options)=>{
  dbCalls++;
  expect(new Headers(options?.headers).get('Content-Profile')).toBe('monitor_v2');
  const path=new URL(String(input)).pathname;
  if(path.endsWith('/claim_notifications'))return Response.json(rows);
  if(path.endsWith('/authorize_notification')||path.endsWith('/finish_notification'))return Response.json(true);
  expect(path.endsWith('/maintenance')).toBe(true);
  return Response.json({busy:false});
 },{ownerId:owner,send:async()=>{providerCalls++;return 'accepted';}});
 expect({dbCalls,providerCalls,total:dbCalls+providerCalls}).toEqual({dbCalls:6,providerCalls:2,total:8});
});

it('does not touch Preview backend or injected transport with unexpected scheduled invocation',async()=>{
 const calls:string[]=[];
 const preview={...env,APP_ORIGIN:'https://beta.router.nicx.me',SUPABASE_URL:'https://bjpyiselwmzxfdnnubgo.supabase.co',PREVIEW_FALLBACK_ORIGIN:'https://beta-nicx-router-monitor.nicx.workers.dev',TELEGRAM_BOT_TOKEN:'fixture',TELEGRAM_CHAT_ID:'123',TELEGRAM_OWNER_ID:'fixture'};
 await runScheduled(preview,async(input,init)=>{
  const url=new URL(String(input));
  expect(url.origin).toBe(env.SUPABASE_URL);
  expect(new Headers(init?.headers).get('Content-Profile')).toBe('monitor_v2');
  calls.push(url.pathname);
  return Response.json({busy:false});
 },{ownerId:crypto.randomUUID(),send:async()=>{throw new Error('unexpected send');}});
 expect(calls).toEqual([]);
});
