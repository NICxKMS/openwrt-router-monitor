import {Database,type Env,type Fetcher} from './db';
import {deploymentEnvironment} from './environment';
import {drainV2Notifications,v2NotificationQueue,type NotificationTransport} from './v2-notifications';
import {createV2TelegramTransport} from './v2-telegram';

export async function runScheduled(env:Env,fetcher:Fetcher=fetch,notificationTransport?:NotificationTransport):Promise<void>{
  // Named Preview has no Cron Trigger. Beta maintenance runs in its own
  // database; only verified production bindings may run this handler.
  if(deploymentEnvironment(env)!=='production')return;
  const db=new Database(env,fetcher);
  // A failed maintenance RPC must not starve the independently bounded
  // notification drain. Preserve the first failure for scheduler visibility.
  let maintenanceFailed=false,maintenanceError:unknown;
  try{await db.v2Rpc('maintenance',{});}catch(error){maintenanceFailed=true;maintenanceError=error;}
  try{
    const transport=notificationTransport??createV2TelegramTransport(env,fetcher);
    if(env.V2_TELEGRAM_ENABLED==='1'&&!transport)throw new Error('v2_telegram_configuration_invalid');
    // At most seven additional requests: claim, two authorizations, two
    // sends and two completions. Legacy obligations are reconciled before
    // activation; no V1 consumer or destination is re-enabled here.
    await drainV2Notifications(v2NotificationQueue(db),transport);
  }catch(error){
    if(!maintenanceFailed)throw error;
    // Do not emit private transport/response details.
    console.warn(JSON.stringify({event:'v2_notification_drain_failed_after_maintenance'}));
  }
  if(maintenanceFailed)throw maintenanceError;
}
