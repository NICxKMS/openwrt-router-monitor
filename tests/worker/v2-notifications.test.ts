import { describe, expect, it, vi } from 'vitest';
import { drainV2Notifications, V2_NOTIFICATION_BATCH_LIMIT, V2_NOTIFICATION_TIMEOUT_MS,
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
    await expect(drainV2Notifications(f.queue, { ...f.transport, ownerId: 'bad' })).rejects.toThrow();
    expect(f.claim).not.toHaveBeenCalled();
    f.authorize.mockResolvedValue({ allowed: true });
    await expect(drainV2Notifications(f.queue, f.transport)).rejects.toThrow('invalid_notification_authorization');
    expect(f.send).not.toHaveBeenCalled();
  });
});
