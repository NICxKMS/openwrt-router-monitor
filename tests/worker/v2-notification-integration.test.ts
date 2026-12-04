import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {createApp} from '../../apps/worker/src/app';
import {runScheduled} from '../../apps/worker/src/scheduled';
import {type Env,type Fetcher} from '../../apps/worker/src/db';
import {type NotificationTransport} from '../../apps/worker/src/v2-notifications';

const env:Env={SUPABASE_URL:'https://whpnjrdsksgmtzgvaepx.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_fixture',
  APP_ORIGIN:'https://router.nicx.me'};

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
      // This selected integration suite must fail on any legacy fallback.
      expect(headers.get('Content-Profile')).toBe('monitor_v2');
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
  it('requires an owner session, rejects malformed settings',async()=>{
    const f=await setup();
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
    await runScheduled({...env,APP_ORIGIN:'https://beta.router.nicx.me',SUPABASE_URL:'https://bjpyiselwmzxfdnnubgo.supabase.co',PREVIEW_FALLBACK_ORIGIN:'https://beta-nicx-router-monitor.nicx.workers.dev'},f.fetcher,f.transport);
    expect(f.calls).toHaveLength(0);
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
      return f.fetcher(url.origin==='https://bjpyiselwmzxfdnnubgo.supabase.co'?env.SUPABASE_URL+url.pathname:input,init);
    });
    const app=createApp(provider);
    const disabled={...config,APP_ORIGIN:'https://beta.router.nicx.me',SUPABASE_URL:'https://bjpyiselwmzxfdnnubgo.supabase.co',PREVIEW_FALLBACK_ORIGIN:'https://beta-nicx-router-monitor.nicx.workers.dev'};
    expect(await (await app.fetch(new Request(disabled.APP_ORIGIN+f.path,{headers:{Authorization:'Bearer fixture.owner.session.jwt'}}),disabled)).json()).toMatchObject({delivery_available:false});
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
