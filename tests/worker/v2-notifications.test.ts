import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { Database, type Fetcher } from '../../apps/worker/src/db';
import { drainV2Notifications, v2NotificationQueue, V2_NOTIFICATION_BATCH_LIMIT, V2_NOTIFICATION_TIMEOUT_MS,
  type NotificationClaim, type NotificationQueue, type NotificationTransport } from '../../apps/worker/src/v2-notifications';

const owner = '00000000-0000-4000-8000-000000000001';
function row(overrides: Partial<NotificationClaim> = {}): NotificationClaim {
  return {
    device_id: '00000000-0000-4000-8000-000000000002',
    incident_id: '00000000-0000-4000-8000-000000000003',
    event: 'opened', lease_id: crypto.randomUUID(), attempts: 1,
    metric: 'cpu', value: 88, created_at: '2026-12-01T00:00:00+00:00', ...overrides,
  };
}
function fixture(rows: unknown = [row()]) {
  const claim = vi.fn(async (_owner: string, _limit: number): Promise<unknown> => rows);
  const authorize = vi.fn(async (_owner: string, _row: NotificationClaim): Promise<unknown> => true);
  const finish = vi.fn(async (_row: NotificationClaim, _ok: boolean): Promise<unknown> => true);
  const send = vi.fn<NotificationTransport['send']>(async () => 'accepted');
  return { claim, authorize, finish, send, queue: { claim, authorize, finish } satisfies NotificationQueue,
    transport: { ownerId: owner, send } satisfies NotificationTransport };
}

describe('V2 bounded notification drain, injected transport only', () => {
  it('does not lease when there is no configured transport', async () => {
    const f = fixture();
    expect(await drainV2Notifications(f.queue)).toEqual({ claimed: 0, delivered: 0, unsuccessful: 0, ambiguous: 0, skipped: 0, stale: 0 });
    expect(f.claim).not.toHaveBeenCalled();
  });
  it('checks owner and lease immediately before each sequential send', async () => {
    const first = row(), second = row({ incident_id: crypto.randomUUID(), event: 'resolved' });
    const f = fixture([first, second]);
    f.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await drainV2Notifications(f.queue, f.transport)).toMatchObject({ claimed: 2, delivered: 1, skipped: 1 });
    expect(f.claim).toHaveBeenCalledWith(owner, V2_NOTIFICATION_BATCH_LIMIT);
    expect(f.authorize.mock.calls).toEqual([[owner, first], [owner, second]]);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.finish.mock.calls).toEqual([[first, true]]);
    expect(f.send.mock.calls[0][0]).not.toHaveProperty('lease_id');
    expect(f.send.mock.calls[0][0]).not.toHaveProperty('attempts');
  });
  it('preserves a stable transition identity when a provider accepts but the response is lost', async () => {
    const first = row(), second = { ...first, lease_id: crypto.randomUUID(), attempts: 2 };
    const f = fixture();
    const accepted = new Set<string>();
    f.claim.mockResolvedValueOnce([first]).mockResolvedValueOnce([second]);
    f.send.mockImplementationOnce(async message => {
      accepted.add(message.idempotencyKey);
      throw new Error('private provider response lost');
    }).mockImplementationOnce(async message => {
      expect(accepted.has(message.idempotencyKey)).toBe(true);
      return 'accepted';
    });
    expect(await drainV2Notifications(f.queue, f.transport)).toMatchObject({ delivered: 0, unsuccessful: 1, ambiguous: 1 });
    expect(await drainV2Notifications(f.queue, f.transport)).toMatchObject({ delivered: 1, ambiguous: 0 });
    expect(f.finish.mock.calls).toEqual([[first, false], [second, true]]);
    expect(f.send.mock.calls[0][0]).toEqual(f.send.mock.calls[1][0]);
    expect(f.claim).toHaveBeenCalledTimes(2);
    expect(f.send).toHaveBeenCalledTimes(2);
  });
  it('aborts a timed-out send and never reports a late positive result as recorded delivery', async () => {
    vi.useFakeTimers();
    try {
      const first = row(), f = fixture([first]);
      let signal: AbortSignal | undefined;
      let complete: ((value: 'accepted') => void) | undefined;
      f.send.mockImplementation((_message, s) => {
        signal = s;
        return new Promise(resolve => { complete = resolve; });
      });
      const work = drainV2Notifications(f.queue, f.transport);
      await vi.advanceTimersByTimeAsync(V2_NOTIFICATION_TIMEOUT_MS);
      expect(await work).toMatchObject({ delivered: 0, ambiguous: 1, unsuccessful: 1 });
      expect(signal?.aborted).toBe(true);
      complete?.('accepted');
      await Promise.resolve();
      expect(f.finish.mock.calls).toEqual([[first, false]]);
    } finally { vi.useRealTimers(); }
  });
  it('does not claim delivery if completion is stale after disable, revoke or lease expiry', async () => {
    const f = fixture();
    f.finish.mockResolvedValue(false);
    expect(await drainV2Notifications(f.queue, f.transport)).toMatchObject({ delivered: 0, stale: 1 });
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.finish).toHaveBeenCalledTimes(1);
  });
  it('does not retry an ambiguous completion within the invocation', async () => {
    const f = fixture();
    f.finish.mockRejectedValue(new Error('lost completion response'));
    await expect(drainV2Notifications(f.queue, f.transport)).rejects.toThrow('lost completion response');
    expect(f.claim).toHaveBeenCalledTimes(1);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.finish).toHaveBeenCalledTimes(1);
  });
  it('distinguishes explicit rejection from positive acceptance', async () => {
    const f = fixture();
    f.send.mockResolvedValue('rejected');
    expect(await drainV2Notifications(f.queue, f.transport)).toMatchObject({ delivered: 0, unsuccessful: 1, ambiguous: 0 });
    expect(f.finish.mock.calls[0][1]).toBe(false);
  });
  it.each([
    { rows: [row({ attempts: 6 })] }, { rows: [row(), row(), row()] }, { rows: [row({ device_id: 'bad' })] },
  ])('rejects malformed or oversized claims before any provider call', async ({rows}) => {
    const f = fixture(rows);
    await expect(drainV2Notifications(f.queue, f.transport)).rejects.toThrow('invalid_notification_claim');
    expect(f.send).not.toHaveBeenCalled();
    expect(f.finish).not.toHaveBeenCalled();
  });
  it('rejects duplicate transitions in a claim before sending either', async () => {
    const f = fixture([row(), row()]);
    await expect(drainV2Notifications(f.queue, f.transport)).rejects.toThrow('duplicate_notification_claim');
    expect(f.send).not.toHaveBeenCalled();
  });
  it('fails closed on invalid authorization or owner binding', async () => {
    const f = fixture();
    await expect(drainV2Notifications(f.queue, { ...f.transport, ownerId: 'bad' })).rejects.toThrow(/Invalid UUID/i);
    expect(f.claim).not.toHaveBeenCalled();
    f.authorize.mockResolvedValue({ allowed: true });
    await expect(drainV2Notifications(f.queue, f.transport)).rejects.toThrow('invalid_notification_authorization');
    expect(f.send).not.toHaveBeenCalled();
  });
});


// Exercise actual schema RPCs via the Worker's real Database adapter. Only
// the HTTP framing and the provider are injected; no network or hosted DB.
describe('V2 notification delivery with disposable SQL and fake provider', () => {
  let db: PGlite;
  const query = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows as Record<string, any>[];
  beforeAll(async () => {
    db = new PGlite();
    await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
    for (const file of ['runtime','billing','live','history','control','ingest','reclaim']) {
      await db.exec(readFileSync(new URL('../../v2/schema/compact-'+file+'.sql',import.meta.url),'utf8'));
    }
  });
  afterAll(async () => { await db?.close(); });
  async function setup() {
    const ownerId=crypto.randomUUID(), device=crypto.randomUUID(), incident=crypto.randomUUID();
    await db.exec('reset role');
    await query('insert into auth.users values($1)',[ownerId]);
    await query("insert into monitor_v2.devices values($1,$2,'notification fixture')",[device,ownerId]);
    await query('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[device,crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','')]);
    await db.exec('set role service_role');
    await query('select monitor_v2.set_notification_enabled($1,$2,true)',[ownerId,device]);
    await query("insert into monitor_v2.alert_incidents(device_id,id,metric,opened_at,value) values($1,$2,'cpu',now(),88)",[device,incident]);
    const rpcCalls: string[]=[];
    const fetcher: Fetcher=async (input,init) => {
      const name=new URL(String(input)).pathname.split('/').pop()!;
      expect(new Headers(init?.headers).get('Content-Profile')).toBe('monitor_v2');
      expect(new Headers(init?.headers).get('Accept-Profile')).toBe('monitor_v2');
      expect(init?.method).toBe('POST');
      rpcCalls.push(name);
      const args=JSON.parse(String(init?.body));
      const keys: Record<string,string[]> = {
        claim_notifications:['p_owner','p_limit'],
        authorize_notification:['p_owner','p_device','p_incident','p_event','p_lease'],
        finish_notification:['p_device','p_incident','p_event','p_lease','p_ok'],
      };
      expect(Object.keys(args).sort()).toEqual(keys[name].slice().sort());
      const result=await query('select monitor_v2.'+name+'('+keys[name].map((_,i)=>'$'+(i+1)).join(',')+') result',keys[name].map(k=>args[k]));
      return Response.json(result[0].result);
    };
    const queue=v2NotificationQueue(new Database({SUPABASE_URL:'https://whpnjrdsksgmtzgvaepx.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_fixture',APP_ORIGIN:'https://router.nicx.me'},fetcher));
    const send=vi.fn<NotificationTransport['send']>(async ()=>'accepted');
    const transport={ownerId,send};
    const state=async()=>await query('select event,attempts,lease_id,delivered_at,failed_at from monitor_v2.notification_outbox where device_id=$1 order by event',[device]);
    const retry=()=>query("update monitor_v2.notification_outbox set available_at=now()-interval '1 second' where device_id=$1",[device]);
    const resolve=()=>query('update monitor_v2.alert_incidents set resolved_at=now() where device_id=$1 and id=$2',[device,incident]);
    return {ownerId,device,incident,queue,send,transport,state,retry,resolve,rpcCalls};
  }
  it('retries lost provider acceptance with the same key and blocks recovery until opening terminal',async()=>{
    const f=await setup();await f.resolve();
    f.send.mockRejectedValueOnce(new Error('provider accepted but acknowledgement lost'));
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:1,delivered:0,ambiguous:1});
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:0});
    await f.retry();
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:1,delivered:1});
    expect(f.send.mock.calls[0][0].idempotencyKey).toBe(f.send.mock.calls[1][0].idempotencyKey);
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:1,delivered:1});
    expect(f.send.mock.calls.map(x=>x[0].event)).toEqual(['opened','opened','resolved']);
    expect((await f.state()).map(r=>[r.event,r.attempts,Boolean(r.delivered_at)])).toEqual([['opened',2,true],['resolved',1,true]]);
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:0});
  });
  it('bounds ambiguous retries, terminal opening releases recovery, and expiry cleans rows',async()=>{
    const f=await setup();await f.resolve();f.send.mockResolvedValue('unknown');
    for(let i=1;i<=5;i++){
      await f.retry();
      expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:1,delivered:0,ambiguous:1});
      expect((await f.state())[0].attempts).toBe(i);
      expect(f.send.mock.calls.at(-1)?.[0].event).toBe('opened');
    }
    expect((await f.state())[0].failed_at).not.toBeNull();
    expect(await drainV2Notifications(f.queue,{...f.transport,send:async()=> 'accepted'})).toMatchObject({claimed:1,delivered:1});
    await query("update monitor_v2.notification_outbox set created_at=now()-interval '3 days' where device_id=$1",[f.device]);
    await query('select monitor_v2.reclaim_notifications($1,now())',[f.device]);
    expect(await f.state()).toEqual([]);
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:0});
  });
  it('recovers from expired final lease without allowing stale completion',async()=>{
    const f=await setup();await f.resolve();
    await query("update monitor_v2.notification_outbox set attempts=4 where device_id=$1 and event='opened'",[f.device]);
    const [leased]=await f.queue.claim(f.ownerId,1) as NotificationClaim[];
    expect(leased.attempts).toBe(5);
    await query("update monitor_v2.notification_outbox set lease_until=now()-interval '1 second' where device_id=$1 and event='opened'",[f.device]);
    expect(await f.queue.finish(leased,true)).toBe(false);
    expect(await f.queue.authorize(f.ownerId,leased)).toBe(false);
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:0});
    await query('select monitor_v2.reclaim_notifications($1,now())',[f.device]);
    expect((await f.state())[0].failed_at).not.toBeNull();
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:1,delivered:1});
    expect(f.send.mock.calls[0][0].event).toBe('resolved');
  });
  it.each(['disable','revoke'] as const)('does not send after %s between claim and preflight',async(kind)=>{
    const f=await setup();
    const claim=f.queue.claim;
    const guarded={...f.queue,claim:async (owner:string,limit:number)=>{
      const rows=await claim(owner,limit);
      if(kind==='disable')await query('select monitor_v2.set_notification_enabled($1,$2,false)',[f.ownerId,f.device]);
      else await query('select monitor_v2.change_credential($1,$2,null)',[f.ownerId,f.device]);
      return rows;
    }};
    expect(await drainV2Notifications(guarded,f.transport)).toMatchObject({claimed:1,skipped:1,delivered:0});
    expect(f.send).not.toHaveBeenCalled();
    expect(await f.state()).toEqual([]);
  });
  it('does not record a send as delivered if disabled during the external call',async()=>{
    const f=await setup();
    f.send.mockImplementationOnce(async()=>{
      await query('select monitor_v2.set_notification_enabled($1,$2,false)',[f.ownerId,f.device]);
      return 'accepted';
    });
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:1,stale:1,delivered:0});
    expect(await f.state()).toEqual([]);
  });
  it('does not repeat a delivered transition when the database completion response is lost',async()=>{
    const f=await setup();await f.resolve();
    const finish=f.queue.finish;
    const ambiguous={...f.queue,finish:async (row:NotificationClaim,ok:boolean)=>{
      expect(await finish(row,ok)).toBe(true);
      throw new Error('lost committed completion reply');
    }};
    await expect(drainV2Notifications(ambiguous,f.transport)).rejects.toThrow('lost committed completion reply');
    expect((await f.state())[0].delivered_at).not.toBeNull();
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:1,delivered:1});
    expect(f.send.mock.calls.map(x=>x[0].event)).toEqual(['opened','resolved']);
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:0});
  });
  it('does not lease recovery ahead of an attempted opening that awaits retention reclamation',async()=>{
    const f=await setup();await f.resolve();
    // A provider attempt may have succeeded despite a lost acknowledgement.
    f.send.mockResolvedValueOnce('unknown');
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:1,delivered:0,ambiguous:1});
    expect((await f.state())[0].attempts).toBe(1);
    // Age only the attempted opening past its pending horizon. Recovery
    // waits for its actual removal by maintenance.
    await query("update monitor_v2.notification_outbox set created_at=now()-interval '3 days' where device_id=$1 and event='opened'",[f.device]);
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:0});
    await query('select monitor_v2.reclaim_notifications($1,now())',[f.device]);
    expect((await f.state()).map(r=>r.event)).toEqual(['resolved']);
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:1,delivered:1});
    expect(f.send.mock.calls.map(x=>x[0].event)).toEqual(['opened','resolved']);
    expect(f.send.mock.calls[1][0]).toMatchObject({event:'resolved',incidentId:f.incident,metric:'cpu',value:88});
  });
  it('reclaims the resolution with an expired opening that was never attempted',async()=>{
    const f=await setup();await f.resolve();
    await query("update monitor_v2.notification_outbox set created_at=now()-interval '3 days' where device_id=$1 and event='opened'",[f.device]);
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:0});
    await query('select monitor_v2.reclaim_notifications($1,now())',[f.device]);
    expect(await f.state()).toEqual([]);
    expect(await drainV2Notifications(f.queue,f.transport)).toMatchObject({claimed:0});
    expect(f.send).not.toHaveBeenCalled();
  });
  it('does not claim with another owner and does not lease without a provider',async()=>{
    const f=await setup();
    expect(await drainV2Notifications(f.queue,{...f.transport,ownerId:crypto.randomUUID()})).toMatchObject({claimed:0});
    expect(await drainV2Notifications(f.queue)).toMatchObject({claimed:0});
    expect((await f.state())[0].attempts).toBe(0);
    expect(f.send).not.toHaveBeenCalled();
  });
});
