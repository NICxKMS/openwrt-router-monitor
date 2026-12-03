import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {createApp} from '../../apps/worker/src/app';
import {runScheduled} from '../../apps/worker/src/scheduled';
import {type Env,type Fetcher} from '../../apps/worker/src/db';
import {type NotificationTransport,type NotificationClaim} from '../../apps/worker/src/v2-notifications';

const env:Env={SUPABASE_URL:'https://fixture.invalid',SUPABASE_SECRET_KEY:'sb_secret_fixture',
  APP_ORIGIN:'https://fixture.invalid',EXPERIMENTAL_V2:'1',DATABASE_CRON_OWNS_MAINTENANCE:'1'};

describe('V2 owner settings and scheduled delivery against disposable SQL',()=>{
  let db:PGlite;
  const q=async(sql:string,params:unknown[]=[]) => (await db.query(sql,params)).rows as Record<string,any>[];
  beforeAll(async()=>{
    db=new PGlite();
    await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
    for(const name of ['runtime','billing','live','history','control','ingest','reclaim'])
      await db.exec(readFileSync(new URL('../../v2/schema/compact-'+name+'.sql',import.meta.url),'utf8'));
  });
  afterAll(async()=>{await db?.close();});
  async function setup(){
    const owner=crypto.randomUUID(),other=crypto.randomUUID(),device=crypto.randomUUID();
    await db.exec('reset role');
    await q('insert into auth.users values($1),($2)',[owner,other]);
    await q("insert into monitor_v2.devices values($1,$2,'notification integration')",[device,owner]);
    await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[device,crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','')]);
    await db.exec('set role service_role');
    const calls:string[]=[];
    const fetcher:Fetcher=async(input,init)=>{
      const url=new URL(String(input)),headers=new Headers(init?.headers);
      expect(url.origin).toBe(env.SUPABASE_URL);
      calls.push(url.pathname+':'+(headers.get('Content-Profile')??'public'));
      if(url.pathname==='/auth/v1/user'){
        const token=headers.get('Authorization');
        if(token==='Bearer fixture.owner.session.jwt')return Response.json({id:owner});
        if(token==='Bearer fixture.other.session.jwt')return Response.json({id:other});
        return Response.json({message:'unauthorized'},{status:401});
      }
      const name=url.pathname.split('/').at(-1)!;
      if(headers.get('Content-Profile')!=='monitor_v2'){
        if(name==='claim_storage_deletions'||name==='claim_notification_attempts')return Response.json([]);
        if(name==='maintenance')return Response.json({});
        throw new Error('unexpected legacy call '+name);
      }
      expect(headers.get('Accept-Profile')).toBe('monitor_v2');
      expect(headers.get('apikey')).toBe(env.SUPABASE_SECRET_KEY);
      expect(headers.get('Authorization')).toBeNull();
      const args=JSON.parse(String(init?.body));
      const names:Record<string,string[]>={
        notification_status:['p_owner','p_device'],
        set_notification_enabled:['p_owner','p_device','p_enabled'],
        maintenance:[],
        claim_notifications:['p_owner','p_limit'],
        authorize_notification:['p_owner','p_device','p_incident','p_event','p_lease'],
        finish_notification:['p_device','p_incident','p_event','p_lease','p_ok'],
      };
      expect(Object.keys(args).sort()).toEqual(names[name].slice().sort());
      try{
        const result=await q('select monitor_v2.'+name+'('+names[name].map((_,i)=>'$'+(i+1)).join(',')+') result',names[name].map(k=>args[k]));
        if(name==='set_notification_enabled')return new Response(null,{status:204});
        return Response.json(result[0].result);
      }catch(e){
        const error=e as {code?:string;message?:string};
        return Response.json({code:error.code,message:error.message},{status:error.code==='42501'?403:400});
      }
    };
    const send=vi.fn<NotificationTransport['send']>(async()=> 'accepted');
    const transport={ownerId:owner,send};
    const app=createApp(fetcher,transport);
    const path='/api/v2/devices/'+device+'/notifications';
    const request=(method='GET',body?:unknown,token='fixture.owner.session.jwt')=>new Request(env.APP_ORIGIN+path,{
      method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),
    });
    const status=async()=>{const r=await app.fetch(request(),env);expect(r.status).toBe(200);return await r.json() as any;};
    const set=async(enabled:boolean)=>{const r=await app.fetch(request('PUT',{enabled}),env);expect(r.status).toBe(200);return await r.json() as any;};
    const incident=async(metric='cpu')=>{
      const id=crypto.randomUUID();
      await q('insert into monitor_v2.alert_incidents(device_id,id,metric,opened_at,value) values($1,$2,$3,now(),88)',[device,id,metric]);
      return id;
    };
    return {owner,other,device,app,path,request,status,set,incident,transport,send,fetcher,calls};
  }
  it('requires an owner session, rejects malformed settings and keeps V2 disabled by default',async()=>{
    const f=await setup();
    expect((await f.app.fetch(f.request(),{...env,EXPERIMENTAL_V2:undefined})).status).toBe(404);
    expect(f.calls).toHaveLength(0);
    expect((await f.app.fetch(f.request('GET',undefined,'nxd_'+'a'.repeat(64)),env)).status).toBe(401);
    expect((await f.app.fetch(f.request('GET',undefined,'fixture.other.session.jwt'),env)).status).toBe(403);
    expect((await f.app.fetch(f.request('PUT',{enabled:true},'fixture.other.session.jwt'),env)).status).toBe(403);
    expect((await f.app.fetch(f.request('PUT',{enabled:'true'}),env)).status).toBe(400);
    expect((await f.app.fetch(f.request('PUT',{enabled:true,owner_id:f.other}),env)).status).toBe(400);
    expect(await f.status()).toMatchObject({device_id:f.device,enabled:false,delivery_available:true,retained:0,suppressed_count:'0'});
    const legacy={...env,TELEGRAM_BOT_TOKEN:'fixture',TELEGRAM_CHAT_ID:'fixture',TELEGRAM_OWNER_ID:f.owner};
    const r=await createApp(f.fetcher).fetch(f.request(),legacy);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({enabled:false,delivery_available:false});
    const wrong=await createApp(f.fetcher,{...f.transport,ownerId:f.other}).fetch(f.request(),env);
    expect(await wrong.json()).toMatchObject({delivery_available:false});
    expect(f.send).not.toHaveBeenCalled();
  });
  it('opts in, schedules only eligible ordered transitions, and opts out without changing alerts',async()=>{
    const f=await setup();await f.incident('temperature');
    expect(await f.set(true)).toMatchObject({enabled:true,retained:0});
    const incident=await f.incident('cpu');
    await q('update monitor_v2.alert_incidents set resolved_at=now() where device_id=$1 and id=$2',[f.device,incident]);
    expect(await f.status()).toMatchObject({pending:2,retained:2,provider_accepted:0});
    await runScheduled(env,f.fetcher,f.transport);
    expect(f.send.mock.calls.map(x=>x[0].event)).toEqual(['opened']);
    expect(await f.status()).toMatchObject({pending:1,provider_accepted:1});
    await runScheduled(env,f.fetcher,f.transport);
    expect(f.send.mock.calls.map(x=>x[0].event)).toEqual(['opened','resolved']);
    expect(await f.status()).toMatchObject({pending:0,provider_accepted:2});
    expect(await f.set(false)).toMatchObject({enabled:false,retained:0,suppressed_count:'0'});
    expect((await q('select count(*)::int n from monitor_v2.alert_incidents where device_id=$1',[f.device]))[0].n).toBe(2);
    await runScheduled(env,f.fetcher,f.transport);
    expect(f.send).toHaveBeenCalledTimes(2);
  });
  it('does not lease without the injected V2 transport, including legacy Telegram configuration',async()=>{
    const f=await setup();await f.set(true);await f.incident();
    f.calls.length=0;
    await runScheduled({...env,TELEGRAM_BOT_TOKEN:'fixture',TELEGRAM_CHAT_ID:'fixture',TELEGRAM_OWNER_ID:f.owner},f.fetcher);
    expect(f.calls).toContain('/rest/v1/rpc/maintenance:monitor_v2');
    expect(f.calls).not.toContain('/rest/v1/rpc/claim_notifications:monitor_v2');
    expect(f.send).not.toHaveBeenCalled();
    expect(await f.status()).toMatchObject({pending:1,leased:0});
    f.calls.length=0;
    await runScheduled({...env,EXPERIMENTAL_V2:undefined},f.fetcher,f.transport);
    expect(f.calls.every(x=>!x.endsWith(':monitor_v2'))).toBe(true);
  });
  it('uses separately configured V2 Telegram via scheduled runtime without injected transport',async()=>{
    const f=await setup();await f.set(true);await f.incident();
    const config={...env,V2_TELEGRAM_ENABLED:'1',V2_TELEGRAM_BOT_TOKEN:'123456:'+ 'x'.repeat(35),
      V2_TELEGRAM_CHAT_ID:'123456789',V2_TELEGRAM_OWNER_ID:f.owner};
    const provider=vi.fn<Fetcher>(async(input,init)=>{
      const url=new URL(String(input));
      if(url.origin==='https://api.telegram.org'){
        expect(JSON.parse(String(init?.body)).chat_id).toBe('123456789');
        return Response.json({ok:true,result:{message_id:1,chat:{id:123456789,type:'private'}}});
      }
      return f.fetcher(input,init);
    });
    const app=createApp(provider);
    const disabled={...config,PREVIEW_FALLBACK_ORIGIN:'https://preview.invalid'};
    expect(await (await app.fetch(f.request(),disabled)).json()).toMatchObject({delivery_available:false});
    await runScheduled(disabled,provider);
    expect(await f.status()).toMatchObject({pending:1});
    expect(await (await app.fetch(f.request(),config)).json()).toMatchObject({delivery_available:true});
    expect(await (await app.fetch(f.request(),{...config,V2_TELEGRAM_OWNER_ID:f.owner.toUpperCase()})).json()).toMatchObject({delivery_available:true});
    await runScheduled(config,provider);
    expect(await f.status()).toMatchObject({pending:0,provider_accepted:1});
    expect(provider.mock.calls.filter(([input])=>new URL(String(input)).origin==='https://api.telegram.org')).toHaveLength(1);
  });
  it('reports retry and exact suppression without interpreting a lost reply as delivery',async()=>{
    const f=await setup();await f.set(true);await f.incident();
    f.send.mockRejectedValueOnce(new Error('provider response lost'));
    await runScheduled(env,f.fetcher,f.transport);
    expect(await f.status()).toMatchObject({pending:1,provider_accepted:0});
    expect((await q('select attempts from monitor_v2.notification_outbox where device_id=$1',[f.device]))[0].attempts).toBe(1);
    await q("update monitor_v2.notification_outbox set available_at=now()-interval '1 second' where device_id=$1",[f.device]);
    await q("update monitor_v2.notification_enabled set suppressed_count=9007199254740993 where device_id=$1",[f.device]);
    await runScheduled(env,f.fetcher,f.transport);
    expect(await f.status()).toMatchObject({provider_accepted:1,suppressed_count:'9007199254740993'});
    expect(f.send.mock.calls[0][0].idempotencyKey).toBe(f.send.mock.calls[1][0].idempotencyKey);
    await q('select monitor_v2.change_credential($1,$2,null)',[f.owner,f.device]);
    expect(await f.status()).toMatchObject({enabled:false,revoked:true,delivery_available:false,retained:0});
    expect((await f.app.fetch(f.request('PUT',{enabled:true}),env)).status).not.toBe(200);
  });
  it('reports bounded leased, pending and unconfirmed states, including retention expiry',async()=>{
    const f=await setup();await f.set(true);
    const ids:string[]=[];
    for(let i=0;i<5;i++){
      const id=crypto.randomUUID();ids.push(id);
      await q("insert into monitor_v2.alert_incidents(device_id,id,metric,opened_at,resolved_at) values($1,$2,'cpu',now(),now())",[f.device,id]);
    }
    await q("update monitor_v2.notification_outbox set attempts=1,lease_id=gen_random_uuid(),lease_until=now()+interval '1 minute' where device_id=$1 and incident_id=$2",[f.device,ids[0]]);
    await q("update monitor_v2.notification_outbox set attempts=5,lease_id=gen_random_uuid(),lease_until=now()-interval '1 minute' where device_id=$1 and incident_id=$2",[f.device,ids[1]]);
    await q("update monitor_v2.notification_outbox set created_at=now()-interval '3 days' where device_id=$1 and incident_id=$2",[f.device,ids[2]]);
    await q("update monitor_v2.notification_outbox set attempts=1,delivered_at=now() where device_id=$1 and incident_id=$2",[f.device,ids[3]]);
    expect(await f.status()).toMatchObject({retained:5,leased:1,pending:1,failed_or_unconfirmed:2,provider_accepted:1});
    await q('select monitor_v2.reclaim_notifications($1,now())',[f.device]);
    expect(await f.status()).toMatchObject({retained:4,leased:1,pending:1,failed_or_unconfirmed:1,provider_accepted:1});
  });
});

it('preserves legacy cleanup when injected V2 delivery cannot claim',async()=>{
  const calls:string[]=[];
  const owner=crypto.randomUUID(),send=vi.fn<NotificationTransport['send']>();
  const fetcher:Fetcher=async(input,init)=>{
    const name=new URL(String(input)).pathname.split('/').at(-1)!;
    calls.push(name);
    if(name==='claim_notifications')return Response.json({code:'PGRST202'},{status:404});
    return Response.json(name==='claim_storage_deletions'?[]:{});
  };
  await expect(runScheduled(env,fetcher,{ownerId:owner,send})).rejects.toThrow();
  expect(calls).toEqual(['maintenance','claim_notifications','claim_storage_deletions']);
  expect(send).not.toHaveBeenCalled();
});

it('bounds the fully populated combined legacy and injected V2 scheduled invocation to 48 subrequests',async()=>{
  vi.useFakeTimers();
  try{
    const owner=crypto.randomUUID();
    const rows:NotificationClaim[]=Array.from({length:2},()=>({
      device_id:crypto.randomUUID(),incident_id:crypto.randomUUID(),event:'opened',
      lease_id:crypto.randomUUID(),attempts:1,metric:'cpu',value:88,created_at:'2026-12-01T00:00:00Z',
    }));
    let requests=0,v1Claims=0,v1Sends=0,v1Finishes=0,v2Claims=0,v2Authorizations=0,v2Sends=0,v2Finishes=0,storageFinishes=0;
    const fetcher:Fetcher=async(input,init)=>{
      requests++;
      const url=new URL(String(input)),name=url.pathname.split('/').at(-1)!;
      const profile=new Headers(init?.headers).get('Content-Profile');
      if(profile==='monitor_v2'){
        if(name==='claim_notifications'){v2Claims++;expect(JSON.parse(String(init?.body)).p_limit).toBe(2);return Response.json(rows);}
        if(name==='authorize_notification'){v2Authorizations++;return Response.json(true);}
        if(name==='finish_notification'){v2Finishes++;return Response.json(true);}
        return Response.json({});
      }
      if(name==='claim_notification_attempts'){v1Claims++;return Response.json(Array.from({length:5},(_,i)=>({id:String(v1Claims*5+i),attempts:1,owner_id:owner,message:'fixture'})));}
      if(name==='sendMessage'){v1Sends++;return Response.json({ok:true});}
      if(name==='finish_notification')v1Finishes++;
      if(name==='claim_storage_deletions')return Response.json(Array.from({length:15},(_,i)=>({id:String(i),object_path:'00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-'+String(i).padStart(12,'0')+'.json.gz'})));
      if(name==='finish_storage_deletion')storageFinishes++;
      return Response.json({});
    };
    const transport:NotificationTransport={ownerId:owner,send:async()=>{requests++;v2Sends++;return 'accepted';}};
    const work=runScheduled({...env,DATABASE_CRON_OWNS_MAINTENANCE:undefined,TELEGRAM_BOT_TOKEN:'fixture',TELEGRAM_CHAT_ID:'fixture',TELEGRAM_OWNER_ID:owner},fetcher,transport);
    await vi.runAllTimersAsync();await work;
    expect({requests,v1Claims,v1Sends,v1Finishes,v2Claims,v2Authorizations,v2Sends,v2Finishes,storageFinishes}).toEqual({
      requests:48,v1Claims:2,v1Sends:10,v1Finishes:10,v2Claims:1,v2Authorizations:2,v2Sends:2,v2Finishes:2,storageFinishes:15,
    });
  }finally{vi.useRealTimers();}
});
