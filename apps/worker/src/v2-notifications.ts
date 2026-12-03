import { z } from 'zod';
import type { Database } from './db';
import {alertMetricSchema,incidentContextShape,validIncidentContext} from '@nicx/shared/v2/alerts';

export const V2_NOTIFICATION_BATCH_LIMIT = 2;
export const V2_NOTIFICATION_TIMEOUT_MS = 5_000;
const claimRow = z.object({
  device_id: z.uuid(),
  incident_id: z.uuid(),
  event: z.enum(['opened', 'resolved']),
  lease_id: z.uuid(),
  attempts: z.number().int().min(1).max(5),
  metric: alertMetricSchema,
  value: z.number().finite().nullable(),
  created_at: z.iso.datetime({ offset: true }),
  ...incidentContextShape,
}).strict().refine(validIncidentContext,{message:'Invalid incident context'});
export type NotificationClaim = z.infer<typeof claimRow>;
export type NotificationOutcome = 'accepted' | 'rejected' | 'unknown';
export interface NotificationMessage {
  readonly idempotencyKey: string;
  readonly deviceId: string;
  readonly incidentId: string;
  readonly event: NotificationClaim['event'];
  readonly metric: NotificationClaim['metric'];
  readonly value: number | null;
  readonly createdAt: string;
  readonly ruleId?:string;
  readonly billingScope?:string;
  readonly quotaLowerBoundBytes?:string;
  readonly quotaLimitBytes?:string;
  readonly eventBootId?:string;
  readonly eventTimeQuality?:NotificationClaim['event_time_quality'];
}
export interface NotificationTransport {
  readonly ownerId: string;
  // Acceptance means a positive provider response, not a read receipt.
  // Providers need not honor the stable idempotency key or cancellation.
  send(message: NotificationMessage, signal: AbortSignal): Promise<NotificationOutcome>;
}
export interface NotificationQueue {
  claim(ownerId: string, limit: number): Promise<unknown>;
  // Recheck owner, opt-in, current credential and exact unexpired lease
  // with enough time remaining for the bounded send. This is not an
  // atomic reservation of an external provider operation.
  authorize(ownerId: string, row: NotificationClaim): Promise<unknown>;
  finish(row: NotificationClaim, accepted: boolean): Promise<unknown>;
}

async function sendBounded(transport: NotificationTransport, row: NotificationClaim): Promise<NotificationOutcome> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const message: NotificationMessage = {
      idempotencyKey: 'v2:' + row.device_id + ':' + row.incident_id + ':' + row.event,
      deviceId: row.device_id,
      incidentId: row.incident_id,
      event: row.event,
      metric: row.metric,
      value: row.value,
      createdAt: row.created_at,
      ...(row.rule_id?{ruleId:row.rule_id}:{}),
      ...(row.billing_scope?{billingScope:row.billing_scope,quotaLowerBoundBytes:row.quota_lower_bound_bytes,quotaLimitBytes:row.quota_limit_bytes}:{}),
      ...(row.event_boot_id?{eventBootId:row.event_boot_id,eventTimeQuality:row.event_time_quality}:{}),
    };
    const deadline = new Promise<'unknown'>(resolve => {
      timer = setTimeout(() => {
        resolve('unknown');
        controller.abort();
      }, V2_NOTIFICATION_TIMEOUT_MS);
    });
    const response = await Promise.race([
      deadline,
      Promise.resolve().then(() => transport.send(message, controller.signal)),
    ]);
    return response === 'accepted' || response === 'rejected' ? response : 'unknown';
  } catch {
    // A transport error, including a lost response, cannot prove that the
    // provider did not accept the message. Never log its private error.
    return 'unknown';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** One bounded, sequential drain. No transport means no claims.
 * The stable transition key spans all leases; the lease fences database
 * completion, not provider delivery. A timeout or crash can cause a
 * duplicate externally. Do not retry immediately inside this invocation:
 * the database owns attempts, backoff, terminal state, order and retention.
 */
export async function drainV2Notifications(queue: NotificationQueue, transport?: NotificationTransport) {
  const result = { claimed: 0, delivered: 0, unsuccessful: 0, ambiguous: 0, skipped: 0, stale: 0 };
  if (!transport) return result;
  const owner = z.uuid().parse(transport.ownerId);
  const rows = z.array(claimRow).max(V2_NOTIFICATION_BATCH_LIMIT).safeParse(
    await queue.claim(owner, V2_NOTIFICATION_BATCH_LIMIT),
  );
  if (!rows.success) throw new Error('invalid_notification_claim');
  const identities = new Set<string>();
  for (const row of rows.data) {
    const key = row.device_id + ':' + row.incident_id + ':' + row.event;
    if (identities.has(key)) throw new Error('duplicate_notification_claim');
    identities.add(key);
  }
  result.claimed = rows.data.length;
  for (const row of rows.data) {
    // Fail closed on a malformed reply or backend error. Never send based
    // merely on a previously claimed row after a revoke, disable or expiry.
    const allowed = await queue.authorize(owner, row);
    if (typeof allowed !== 'boolean') throw new Error('invalid_notification_authorization');
    if (!allowed) {
      result.skipped++;
      continue;
    }
    const outcome = await sendBounded(transport, row);
    if (outcome === 'unknown') result.ambiguous++;
    const accepted = outcome === 'accepted';
    const recorded = await queue.finish(row, accepted);
    if (typeof recorded !== 'boolean') throw new Error('invalid_notification_completion');
    if (!recorded) {
      result.stale++;
      continue;
    }
    if (accepted) result.delivered++;
    else result.unsuccessful++;
  }
  return result;
}


export function v2NotificationQueue(db: Database): NotificationQueue {
  const identity = (row: NotificationClaim) => ({
    p_device: row.device_id, p_incident: row.incident_id, p_event: row.event, p_lease: row.lease_id,
  });
  return {
    claim: (owner, limit) => db.v2Rpc('claim_notifications', { p_owner: owner, p_limit: limit }),
    authorize: (owner, row) => db.v2Rpc('authorize_notification', { p_owner: owner, ...identity(row) }),
    finish: (row, accepted) => db.v2Rpc('finish_notification', { ...identity(row), p_ok: accepted }),
  };
}
