import {Database,type Env,type Fetcher} from './db';
import {drainV2Notifications,v2NotificationQueue,type NotificationTransport} from './v2-notifications';
import {createV2TelegramTransport} from './v2-telegram';

export async function runScheduled(env:Env,fetcher:Fetcher=fetch,notificationTransport?:NotificationTransport):Promise<void>{
  // Preview versions have no scheduled trigger. Unexpected invocations
  // cannot access the isolated backend or deliver any notification.
  if(env.PREVIEW_FALLBACK_ORIGIN)return;
  const db=new Database(env,fetcher);
  await db.v2Rpc('maintenance',{});
  const transport=notificationTransport??createV2TelegramTransport(env,fetcher);
  if(env.V2_TELEGRAM_ENABLED==='1'&&!transport)throw new Error('v2_telegram_configuration_invalid');
  // At most seven additional requests: claim, two authorizations, two
  // sends and two completions. Never call legacy queues or storage cleanup.
  await drainV2Notifications(v2NotificationQueue(db),transport);
}
