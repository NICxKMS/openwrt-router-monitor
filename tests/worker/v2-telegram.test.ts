import {describe,expect,it,vi} from 'vitest';
import {createV2TelegramTransport} from '../../apps/worker/src/v2-telegram';
import type {Env,Fetcher} from '../../apps/worker/src/db';
import type {NotificationMessage} from '../../apps/worker/src/v2-notifications';

const owner='00000000-0000-4000-8000-000000000001';
const token='123456:'+ 'x'.repeat(35);
const env:Env={SUPABASE_URL:'https://fixture.invalid',APP_ORIGIN:'https://fixture.invalid',
  EXPERIMENTAL_V2:'1',V2_TELEGRAM_ENABLED:'1',V2_TELEGRAM_BOT_TOKEN:token,
  V2_TELEGRAM_CHAT_ID:'123456789',V2_TELEGRAM_OWNER_ID:owner};
const message:NotificationMessage={deviceId:'00000000-0000-4000-8000-000000000002',
  incidentId:'00000000-0000-4000-8000-000000000003',idempotencyKey:'v2:fixture',
  event:'opened',metric:'cpu',value:88,createdAt:'2026-12-01T00:00:00Z'};
const positive=()=>Response.json({ok:true,result:{message_id:2,chat:{id:123456789,type:'private'}}});
const signal=()=>new AbortController().signal;

describe('explicit V2 Telegram adapter (fake fetch only)',()=>{
  it('fails closed by default, for Preview, incomplete invalid or reused V1 credentials',()=>{
    for(const patch of [{EXPERIMENTAL_V2:undefined},{V2_TELEGRAM_ENABLED:undefined},
      {PREVIEW_FALLBACK_ORIGIN:'https://preview.invalid'},{V2_TELEGRAM_BOT_TOKEN:undefined},
      {V2_TELEGRAM_BOT_TOKEN:'bad'},{V2_TELEGRAM_CHAT_ID:'-10001'},{V2_TELEGRAM_CHAT_ID:'@group'},
      {V2_TELEGRAM_CHAT_ID:'9999999999999999'},{V2_TELEGRAM_OWNER_ID:'bad'},{TELEGRAM_BOT_TOKEN:token}]){
      expect(createV2TelegramTransport({...env,...patch})).toBeUndefined();
    }
  });
  it('uses fixed HTTPS, abort signal, no paid sends, no forwarding and structured data',async()=>{
    const abort=signal();
    const fetcher=vi.fn<Fetcher>(async(input,init)=>{
      expect(String(input)).toBe('https://api.telegram.org/bot'+token+'/sendMessage');
      expect(init).toMatchObject({method:'POST',redirect:'manual',signal:abort});
      const body=JSON.parse(String(init?.body));
      expect(body).toMatchObject({chat_id:'123456789',allow_paid_broadcast:false,protect_content:true,link_preview_options:{is_disabled:true}});
      expect(body.text).toContain('v2:fixture');expect(body.text).not.toContain(token);
      expect(body.parse_mode).toBeUndefined();
      return positive();
    });
    const t=createV2TelegramTransport(env,fetcher)!;
    expect(t.ownerId).toBe(owner);expect(await t.send(message,abort)).toBe('accepted');expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('does not count malformed, mismatched or non-private responses as accepted',async()=>{
    for(const data of [{ok:true},{ok:true,result:{message_id:1,chat:{id:123456780,type:'private'}}},
      {ok:true,result:{message_id:1,chat:{id:123456789,type:'group'}}},{ok:false,error_code:400}]){
      expect(await createV2TelegramTransport(env,async()=>Response.json(data))!.send(message,signal())).toBe('unknown');
    }
  });
  it('handles explicit provider rejection, ambiguous HTTP failures, redirect and oversized replies without retry',async()=>{
    for(const [status,outcome] of [[429,'rejected'],[403,'rejected'],[503,'unknown'],[302,'unknown']] as const){
      const f=vi.fn<Fetcher>(async()=>Response.json({ok:false,error_code:status},{status}));
      expect(await createV2TelegramTransport(env,f)!.send(message,signal())).toBe(outcome);expect(f).toHaveBeenCalledTimes(1);
    }
    expect(await createV2TelegramTransport(env,async()=>new Response('x'.repeat(20000)))!.send(message,signal())).toBe('unknown');
    expect(await createV2TelegramTransport(env,async()=>{throw new Error('private provider URL');})!.send(message,signal())).toBe('unknown');
  });
  it('paces consecutive attempts and cancels before a delayed send',async()=>{
    vi.useFakeTimers();
    try{
      const f=vi.fn<Fetcher>(async()=>positive()),t=createV2TelegramTransport(env,f)!;
      expect(await t.send(message,signal())).toBe('accepted');
      const c=new AbortController();const second=t.send(message,c.signal);
      await vi.advanceTimersByTimeAsync(1000);expect(f).toHaveBeenCalledTimes(1);
      c.abort();expect(await second).toBe('unknown');expect(f).toHaveBeenCalledTimes(1);
      const third=t.send(message,signal());await vi.advanceTimersByTimeAsync(100);expect(await third).toBe('accepted');expect(f).toHaveBeenCalledTimes(2);
    }finally{vi.useRealTimers();}
  });
});


it('renders independent quota evidence without rounding or arbitrary source text',async()=>{
 const scope='uplink:'+'a'.repeat(32);
 const f=vi.fn<Fetcher>(async(_url,init)=>{
  const {text}=JSON.parse(String(init?.body));
  expect(text).toContain(scope);
  expect(text).toContain('Current quota evidence (at claim): 9007199254740993 bytes / 1000000000 bytes');
  expect(text).toContain('Occurred: '+message.createdAt);
  return positive();
 });
 const t=createV2TelegramTransport(env,f)!;
 expect(await t.send({...message,metric:'billing_quota',value:null,billingScope:scope,quotaLowerBoundBytes:'9007199254740993',quotaLimitBytes:'1000000000'},signal())).toBe('accepted');
 expect(f).toHaveBeenCalledTimes(1);
});
