import { Database, type Env, type Fetcher } from './db';
import { redact } from '@nicx/shared';
import {drainV2Notifications,v2NotificationQueue,type NotificationTransport} from './v2-notifications';
import {createV2TelegramTransport} from './v2-telegram';

interface Notification {id:string;attempts:number;device_id:string;owner_id:string;message:string;severity:string;event:string}
export async function runScheduled(env:Env,fetcher:Fetcher=fetch,notificationTransport?:NotificationTransport):Promise<void>{
  const db=new Database(env,fetcher);
  const runV2=async()=>{
    await db.v2Rpc('maintenance',{});
    const transport=notificationTransport??createV2TelegramTransport(env,fetcher);
    if(env.V2_TELEGRAM_ENABLED==='1'&&!env.PREVIEW_FALLBACK_ORIGIN&&!transport)throw new Error('v2_telegram_configuration_invalid');
    await drainV2Notifications(v2NotificationQueue(db),transport);
  };
  // Explicit cutover mode; only enable after the old deletion queue and
  // archive/rollback obligations have been reconciled. No fallback to an
  // absent V1 schema, old notification destination, or legacy object deletion.
  if(env.V2_ONLY_MAINTENANCE==='1'){
    if(env.EXPERIMENTAL_V2!=='1')throw new Error('v2_maintenance_requires_v2');
    await runV2();
    return;
  }
  // Hosted production runs this independently via pg_cron. Other environments
  // retain the existing fallback unless their own scheduler is verified.
  let maintenanceError:unknown;
  if(env.DATABASE_CRON_OWNS_MAINTENANCE!=='1'){
    try{await db.rpc('maintenance');}catch(error){maintenanceError=error;}
  }
  let v2Error:unknown;
  if(env.EXPERIMENTAL_V2==='1'){
    try{
      // At most seven additional subrequests: claim, two authorizations,
      // sends and completions. Never inherit the legacy V1 destination.
      await runV2();
    }catch(error){v2Error=error;}
  }
  let notificationError:unknown;
  // Do not lease messages when no delivery destination is configured.
  if(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID && env.TELEGRAM_OWNER_ID){
    // Lease short batches so paced delivery plus request deadlines fit the
    // two-minute lease. Never start two messages to the same chat together.
    let previousSend:number|null=null;
    // Two batches leave room under the 50 external subrequest Free limit,
    // including fallback maintenance and the full storage-deletion drain.
    for(let batch=0;batch<2;batch++){
      let rows:Notification[];
      try{rows=await db.rpc<Notification[]>('claim_notification_attempts',{p_limit:5,p_owner:env.TELEGRAM_OWNER_ID});}
      catch(error){notificationError=error;break;}
      for(const row of rows){
        let ok=false,error='notification_destination_not_configured_for_owner';
        if(row.owner_id===env.TELEGRAM_OWNER_ID){
          if(previousSend!==null){
            const wait=Math.max(0,1100-(Date.now()-previousSend));
            if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
          }
          previousSend=Date.now();
          try{
            const r=await fetcher('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:redact(`Nicx Router Monitor · ${row.severity} · ${row.event}\n${row.device_id}\n${row.message}`).slice(0,3000),disable_web_page_preview:true}),signal:AbortSignal.timeout(5000),redirect:'manual'});
            const body=await r.json() as {ok?:boolean};ok=r.ok&&body.ok===true;error=ok?'':'provider_rejected';
          }catch{error='provider_unavailable';}
        }
        try{await db.rpc('finish_notification',{p_id:row.id,p_attempt:row.attempts,p_ok:ok,p_error:ok?null:error});}
        catch(failure){notificationError=failure;}
      }
      if(rows.length<5||notificationError)break;
    }
  }
  const deletions=await db.rpc<{id:string;object_path:string}[]>('claim_storage_deletions',{p_limit:15});
  if(deletions.length){
    // Paths come from the diagnostic deletion trigger, still validate before Storage API.
    const safe=deletions.filter(x=>/^[a-f0-9-]{36}\/[a-f0-9-]{36}\.json\.gz$/i.test(x.object_path));
    let ok=false;
    if(safe.length){try{await db.call('/storage/v1/object/router-diagnostics',{method:'DELETE',body:JSON.stringify({prefixes:safe.map(x=>x.object_path)})});ok=true;}catch{}}
    let cleanupError:unknown;
    for(let offset=0;offset<deletions.length;offset+=3){
      const results=await Promise.allSettled(deletions.slice(offset,offset+3).map(row=>db.rpc('finish_storage_deletion',{p_id:row.id,p_ok:ok&&safe.includes(row),p_error:ok&&safe.includes(row)?null:'storage_delete_failed'})));
      for(const result of results)if(result.status==='rejected')cleanupError=result.reason;
    }
    if(cleanupError)throw cleanupError;
  }
  if(notificationError)throw notificationError;
  if(v2Error)throw v2Error;
  if(maintenanceError)throw maintenanceError;
}
