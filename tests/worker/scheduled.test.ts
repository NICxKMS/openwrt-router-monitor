import {describe,it,expect,vi} from 'vitest';
import {runScheduled} from '../../apps/worker/src/scheduled';
const env={SUPABASE_URL:'https://project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'private',APP_ORIGIN:'https://router.nicx.me'};
describe('cloud notification delivery',()=>{
 it('does not duplicate verified database cron maintenance but still cleans storage',async()=>{
  const calls:string[]=[];
  await runScheduled({...env,DATABASE_CRON_OWNS_MAINTENANCE:'1'},async input=>{
   calls.push(new URL(String(input)).pathname);
   return Response.json([]);
  });
  expect(calls).toEqual(['/rest/v1/rpc/claim_storage_deletions']);
 });
 it('runs maintenance and storage cleanup without leasing undeliverable notifications',async()=>{
  const calls:string[]=[];
  await runScheduled(env,async(input)=>{const u=String(input);calls.push(u);return Response.json(u.endsWith('claim_storage_deletions')?[]:{});});
  expect(calls.some(x=>x.endsWith('maintenance'))).toBe(true);expect(calls.some(x=>x.endsWith('claim_notification_attempts'))).toBe(false);
 });
 it('reports missing current notification RPC and still cleans storage',async()=>{
  const calls:string[]=[];
  await expect(runScheduled({...env,TELEGRAM_BOT_TOKEN:'bot-secret',TELEGRAM_CHAT_ID:'123',TELEGRAM_OWNER_ID:'owner-a'},async input=>{
   const url=new URL(String(input));
   calls.push(url.pathname);
   if(url.pathname.endsWith('claim_notification_attempts'))return Response.json({code:'PGRST202'},{status:404});
   return Response.json(url.pathname.endsWith('claim_storage_deletions')?[]:{});
  })).rejects.toThrow();
  expect(calls).toEqual(['/rest/v1/rpc/maintenance','/rest/v1/rpc/claim_notification_attempts','/rest/v1/rpc/claim_storage_deletions']);
 });
 it('never sends another owners private alert to the configured recipient',async()=>{
  const calls:string[]=[];let finish:any;
  await runScheduled({...env,TELEGRAM_BOT_TOKEN:'bot-secret',TELEGRAM_CHAT_ID:'123',TELEGRAM_OWNER_ID:'owner-a'},async(input,options)=>{
   const u=String(input);calls.push(u);
   if(u.endsWith('claim_notification_attempts'))return Response.json([{id:'n1',attempts:2,owner_id:'owner-b',message:'private other-router info'}]);
   if(u.endsWith('finish_notification'))finish=JSON.parse(String(options?.body));
   return Response.json(u.endsWith('claim_storage_deletions')?[]:{});
  });
  expect(calls.some(x=>x.startsWith('https://api.telegram.org'))).toBe(false);
  expect(finish).toMatchObject({p_id:'n1',p_attempt:2,p_ok:false});
 });
 it('marks delivery only after a provider success response',async()=>{
  let finish:any;
  await runScheduled({...env,TELEGRAM_BOT_TOKEN:'bot-secret',TELEGRAM_CHAT_ID:'123',TELEGRAM_OWNER_ID:'owner-a'},async(input,options)=>{
   const u=String(input);
   if(u.endsWith('claim_notification_attempts'))return Response.json([{id:'n1',attempts:1,device_id:'d1',owner_id:'owner-a',message:'High CPU',severity:'warning',event:'opened'}]);
   if(u.startsWith('https://api.telegram.org'))return Response.json({ok:false},{status:429});
   if(u.endsWith('finish_notification'))finish=JSON.parse(String(options?.body));
   return Response.json(u.endsWith('claim_storage_deletions')?[]:{});
  });expect(finish.p_ok).toBe(false);
 });
});

it('drains fifteen storage deletions per five-minute run with bounded concurrency',async()=>{
 const rows=Array.from({length:15},(_,i)=>({id:String(i),object_path:'00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-'+String(i).padStart(12,'0')+'.json.gz'}));
 let acknowledged=0,inFlight=0,peak=0;
 await runScheduled({...env,DATABASE_CRON_OWNS_MAINTENANCE:'1'},async(input,options)=>{
   const path=new URL(String(input)).pathname;
   if(path.endsWith('claim_storage_deletions')){expect(JSON.parse(String(options?.body)).p_limit).toBe(15);return Response.json(rows);}
   if(path.endsWith('finish_storage_deletion')){
     inFlight++;peak=Math.max(peak,inFlight);
     await new Promise(resolve=>setTimeout(resolve,1));inFlight--;acknowledged++;
     expect(JSON.parse(String(options?.body))).toMatchObject({p_ok:true,p_error:null});
   }
   return Response.json({});
 });
 expect(acknowledged).toBe(15);expect(peak).toBeLessThanOrEqual(3);
});

it('paces successive messages to the configured chat',async()=>{
 const starts:number[]=[];
 await runScheduled({...env,DATABASE_CRON_OWNS_MAINTENANCE:'1',TELEGRAM_BOT_TOKEN:'fixture',TELEGRAM_CHAT_ID:'123',TELEGRAM_OWNER_ID:'owner-a'},async(input,options)=>{
  const url=String(input);
  if(url.endsWith('claim_notification_attempts')){
   expect(JSON.parse(String(options?.body))).toMatchObject({p_limit:5,p_owner:'owner-a'});
   return Response.json([1,2].map(i=>({id:String(i),attempts:1,owner_id:'owner-a',message:'fixture',severity:'warning',event:'opened'})));
  }
  if(url.startsWith('https://api.telegram.org')){starts.push(Date.now());return Response.json({ok:true});}
  return Response.json(url.endsWith('claim_storage_deletions')?[]:{});
 });
 expect(starts).toHaveLength(2);expect(starts[1]-starts[0]).toBeGreaterThanOrEqual(1000);
});


it('keeps a fully populated scheduled invocation below the Free external subrequest limit',async()=>{
 vi.useFakeTimers();
 try{
  let requests=0,claims=0,sends=0,finished=0,deletions=0;
  const work=runScheduled({...env,TELEGRAM_BOT_TOKEN:'fixture',TELEGRAM_CHAT_ID:'123',TELEGRAM_OWNER_ID:'owner-a'},async input=>{
   requests++;
   const path=new URL(String(input)).pathname;
   if(path.endsWith('claim_notification_attempts')){claims++;return Response.json(Array.from({length:5},(_,i)=>({id:String(claims*5+i),attempts:1,owner_id:'owner-a',message:'fixture'})));}
   if(path.endsWith('/sendMessage')){sends++;return Response.json({ok:true});}
   if(path.endsWith('finish_notification'))finished++;
   if(path.endsWith('claim_storage_deletions'))return Response.json(Array.from({length:15},(_,i)=>({id:String(i),object_path:'00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-'+String(i).padStart(12,'0')+'.json.gz'})));
   if(path.endsWith('finish_storage_deletion'))deletions++;
   return Response.json({});
  });
  await vi.runAllTimersAsync();await work;
  expect({claims,sends,finished,deletions,requests}).toEqual({claims:2,sends:10,finished:10,deletions:15,requests:40});
 }finally{vi.useRealTimers();}
});

it('runs V2 maintenance only when enabled and keeps legacy cleanup even if it fails',async()=>{
 const calls:string[]=[];
 const fetcher=async(input:RequestInfo|URL,options?:RequestInit)=>{
  const path=new URL(String(input)).pathname;
  const profile=new Headers(options?.headers).get('Content-Profile');
  calls.push(path+':'+(profile??'public'));
  if(profile==='monitor_v2')return Response.json({code:'PGRST202'},{status:404});
  return Response.json([]);
 };
 await expect(runScheduled({...env,DATABASE_CRON_OWNS_MAINTENANCE:'1',EXPERIMENTAL_V2:'1'},fetcher)).rejects.toThrow();
 expect(calls).toEqual(['/rest/v1/rpc/maintenance:monitor_v2','/rest/v1/rpc/claim_storage_deletions:public']);
});

it.each([false,true])('isolates failed legacy maintenance from enabled V2 and storage work (V2=%s)',async(enabled)=>{
 const calls:string[]=[];
 await expect(runScheduled({...env,EXPERIMENTAL_V2:enabled?'1':'0'},async(input,options)=>{
   const path=new URL(String(input)).pathname;
   const profile=new Headers(options?.headers).get('Content-Profile')??'public';
   calls.push(path+':'+profile);
   if(path.endsWith('/maintenance')&&profile==='public')return Response.json({code:'PGRST202'},{status:404});
   return Response.json([]);
 })).rejects.toThrow();
 expect(calls).toEqual([
   '/rest/v1/rpc/maintenance:public',
   ...(enabled?['/rest/v1/rpc/maintenance:monitor_v2']:[]),
   '/rest/v1/rpc/claim_storage_deletions:public'
 ]);
});


it('V2-only cutover scheduler never touches legacy RPCs or old storage',async()=>{
 const calls:string[]=[];
 const owner='00000000-0000-4000-8000-000000000001';
 const transport={ownerId:owner,send:async()=>{throw new Error('unexpected send');}};
 await runScheduled({...env,EXPERIMENTAL_V2:'1',V2_ONLY_MAINTENANCE:'1',
  TELEGRAM_BOT_TOKEN:'legacy',TELEGRAM_CHAT_ID:'123',TELEGRAM_OWNER_ID:'old'},async(input,options)=>{
   const path=new URL(String(input)).pathname;
   expect(new Headers(options?.headers).get('Content-Profile')).toBe('monitor_v2');
   calls.push(path);
   return Response.json(path.endsWith('claim_notifications')?[]:{busy:false});
 },transport);
 expect(calls).toEqual(['/rest/v1/rpc/maintenance','/rest/v1/rpc/claim_notifications']);
});

it('V2-only mode fails closed if V2 is disabled or maintenance fails',async()=>{
 const fetcher=vi.fn(async()=>Response.json({code:'PGRST202'},{status:404}));
 await expect(runScheduled({...env,V2_ONLY_MAINTENANCE:'1'},fetcher)).rejects.toThrow('v2_maintenance_requires_v2');
 expect(fetcher).not.toHaveBeenCalled();
 await expect(runScheduled({...env,V2_ONLY_MAINTENANCE:'1',EXPERIMENTAL_V2:'1'},fetcher)).rejects.toThrow();
 expect(fetcher).toHaveBeenCalledTimes(1);
});


it('V2-only mode uses eight external requests at full two-item notification capacity',async()=>{
 const owner=crypto.randomUUID();
 const rows=Array.from({length:2},()=>({device_id:crypto.randomUUID(),incident_id:crypto.randomUUID(),
  event:'opened',lease_id:crypto.randomUUID(),attempts:1,metric:'cpu',value:90,created_at:'2026-12-01T00:00:00Z'}));
 let dbCalls=0,providerCalls=0;
 await runScheduled({...env,EXPERIMENTAL_V2:'1',V2_ONLY_MAINTENANCE:'1'},async(input,options)=>{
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

it('reports invalid enabled V2 Telegram configuration without leasing work',async()=>{
 const calls:string[]=[];
 await expect(runScheduled({...env,EXPERIMENTAL_V2:'1',V2_ONLY_MAINTENANCE:'1',V2_TELEGRAM_ENABLED:'1'},async input=>{
  calls.push(new URL(String(input)).pathname);return Response.json({});
 })).rejects.toThrow('v2_telegram_configuration_invalid');
 expect(calls).toEqual(['/rest/v1/rpc/maintenance']);
});
