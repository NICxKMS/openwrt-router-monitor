import {it,expect,vi} from 'vitest';
import {runScheduled} from '../../apps/worker/src/scheduled';
const env={SUPABASE_URL:'https://project.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_fixture',APP_ORIGIN:'https://router.nicx.me'};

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

it('V2-only mode fails closed if maintenance fails',async()=>{
 const fetcher=vi.fn(async()=>Response.json({code:'PGRST202'},{status:404}));
 await expect(runScheduled(env,fetcher)).rejects.toThrow();
 expect(fetcher).toHaveBeenCalledTimes(1);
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
 const preview={...env,PREVIEW_FALLBACK_ORIGIN:'https://preview.invalid',TELEGRAM_BOT_TOKEN:'fixture',TELEGRAM_CHAT_ID:'123',TELEGRAM_OWNER_ID:'fixture'};
 await runScheduled(preview,async(input,init)=>{
  const url=new URL(String(input));
  expect(url.origin).toBe(env.SUPABASE_URL);
  expect(new Headers(init?.headers).get('Content-Profile')).toBe('monitor_v2');
  calls.push(url.pathname);
  return Response.json({busy:false});
 },{ownerId:crypto.randomUUID(),send:async()=>{throw new Error('unexpected send');}});
 expect(calls).toEqual([]);
});
