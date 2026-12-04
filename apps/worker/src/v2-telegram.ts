import {z} from 'zod';
import type {Env,Fetcher} from './db';
import {deploymentEnvironment} from './environment';
import type {NotificationTransport,NotificationOutcome} from './v2-notifications';

const botToken = /^[0-9]{5,20}:[A-Za-z0-9_-]{20,100}$/;
const chatId = /^[1-9][0-9]{0,15}$/;
const reply = z.object({
  ok:z.literal(true),
  result:z.object({message_id:z.number().int().positive(),chat:z.object({id:z.number().int().positive(),type:z.literal('private')})}),
});
const rejection = z.object({ok:z.literal(false),error_code:z.number().int()});
const MAX_REPLY_BYTES=16_384;

async function readBounded(response:Response):Promise<unknown>{
  if(!response.body)return null;
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let size=0,text='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)return JSON.parse(text+decoder.decode());
      size+=value.byteLength;
      if(size>MAX_REPLY_BYTES){void reader.cancel().catch(()=>{});return null;}
      text+=decoder.decode(value,{stream:true});
    }
  }finally{reader.releaseLock();}
}

async function pace(delay:number, signal:AbortSignal):Promise<boolean>{
  if(signal.aborted)return false;
  if(delay<=0)return true;
  return new Promise(resolve=>{
    const finish=(ok:boolean)=>{clearTimeout(timer);signal.removeEventListener('abort',abort);resolve(ok);};
    const abort=()=>finish(false);
    const timer=setTimeout(()=>finish(true),delay);
    signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted)abort();
  });
}

/** Explicitly configured V2-only private-chat transport. A Preview has no
 * scheduled trigger; never inherit or silently reuse V1 destinations.
 * A provider acknowledgement is not a user read receipt or idempotency. */
export function createV2TelegramTransport(env:Env,fetcher:Fetcher=fetch):NotificationTransport|undefined{
  if(env.V2_TELEGRAM_ENABLED!=='1')return;
  try{if(deploymentEnvironment(env)!=='production')return;}catch{return;}
  const token=env.V2_TELEGRAM_BOT_TOKEN,chat=env.V2_TELEGRAM_CHAT_ID,owner=env.V2_TELEGRAM_OWNER_ID;
  if(!token||!botToken.test(token)||token===env.TELEGRAM_BOT_TOKEN||!chat||!chatId.test(chat)||
    !Number.isSafeInteger(Number(chat))||!z.uuid().safeParse(owner).success||!owner)return;
  let previousSend:number|undefined;
  return {ownerId:owner.toLowerCase(),async send(message,signal):Promise<NotificationOutcome>{
    // Only structured incident fields; never send logs, payloads, tokens,
    // names, addresses, or arbitrary text to the external provider.
    const text=[
      'Nicx Router Monitor V2 · '+message.event,
      'Metric: '+message.metric+(message.value===null?'':' · '+message.value),
      'Device: '+message.deviceId,
      ...(message.ruleId?['Rule: '+message.ruleId]:[]),
      ...(message.billingScope?['Scope: '+message.billingScope,'Current quota evidence (at claim): '+message.quotaLowerBoundBytes+' bytes / '+message.quotaLimitBytes+' bytes']:[]),
      ...(message.eventBootId?['Boot: '+message.eventBootId,'Time quality: '+message.eventTimeQuality]:[]),
      'Occurred: '+message.createdAt,
      'Event: '+message.idempotencyKey,
    ].join('\n');
    try{
      if(!await pace(previousSend===undefined?0:Math.max(0,1100-(Date.now()-previousSend)),signal))return 'unknown';
      previousSend=Date.now();
      const response=await fetcher('https://api.telegram.org/bot'+token+'/sendMessage',{
        method:'POST',headers:{'Content-Type':'application/json'},redirect:'manual',signal,
        body:JSON.stringify({chat_id:chat,text,link_preview_options:{is_disabled:true},allow_paid_broadcast:false,protect_content:true}),
      });
      if(signal.aborted)return 'unknown';
      if(response.status>=300&&response.status<400){void response.body?.cancel().catch(()=>{});return 'unknown';}
      const data=await readBounded(response);
      if(response.ok){
        const parsed=reply.safeParse(data);
        return parsed.success&&String(parsed.data.result.chat.id)===chat?'accepted':'unknown';
      }
      // A valid provider 4xx rejection is distinct from an ambiguous
      // timeout, malformed reply or server failure. No immediate retries.
      const failed=rejection.safeParse(data);
      return response.status>=400&&response.status<500&&failed.success&&failed.data.error_code===response.status?'rejected':'unknown';
    }catch{return 'unknown';}
  }};
}
