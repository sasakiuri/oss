import { describe, expect, it, vi } from 'vitest';

import { OperatorSessionNotifier } from '@/main/modules/operator-access/application/OperatorSessionNotifier';
import type { OperatorAccessStatus } from '@/shared/ipc/contracts';

const START = Date.parse('2026-12-16T10:00:00.000Z');
const operator = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Range Officer',
  permissions: ['OPERATE' as const],
  officialRoles: [],
  disabled: false,
};
const signedIn = (expiresAt: number): OperatorAccessStatus => ({
  enabled: true,
  setupRequired: false,
  actor: operator,
  expiresAt: new Date(expiresAt).toISOString(),
});
const signedOut: OperatorAccessStatus = { enabled: true, setupRequired: false, actor: null, expiresAt: null };

function setup() {
  let time = START;
  const statuses = new Map<number, OperatorAccessStatus>();
  const timers: { at: number; callback: () => void; cancelled: boolean }[] = [];
  const send = vi.fn<(senderId: number, status: OperatorAccessStatus) => boolean>(() => true);
  const notifier = new OperatorSessionNotifier({
    status: (senderId) => statuses.get(senderId) ?? signedOut,
    send,
    schedule: (delayMs, callback) => {
      const timer = { at: time + delayMs, callback, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    now: () => time,
  });
  /** Advances the clock and runs the checks that are due. */
  const advance = (ms: number) => {
    time += ms;
    for (const timer of timers.filter((value) => !value.cancelled && value.at <= time)) {
      timer.cancelled = true;
      timer.callback();
    }
  };
  const pending = () => timers.filter((timer) => !timer.cancelled).map((timer) => timer.at - START);
  return { notifier, statuses, send, advance, pending };
}

describe('OperatorSessionNotifier', () => {
  it('sends a followed window its new status when its operator signs in or out', () => {
    const { notifier, statuses, send } = setup();
    notifier.follow(1, signedOut);
    statuses.set(1, signedIn(START + 1_800_000));
    notifier.changed();
    statuses.set(1, signedOut);
    notifier.changed();
    expect(send.mock.calls).toEqual([
      [1, signedIn(START + 1_800_000)],
      [1, signedOut],
    ]);
  });

  it('sends nothing to a window that never read its status, and nothing for an unchanged status', () => {
    const { notifier, statuses, send } = setup();
    statuses.set(2, signedIn(START + 1_800_000));
    notifier.changed();
    notifier.follow(1, signedOut);
    notifier.changed();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing when an operation only extends the session, and checks again at the new expiry', () => {
    const { notifier, statuses, send, advance, pending } = setup();
    notifier.follow(1, signedIn(START + 1_800_000));
    expect(pending()).toEqual([1_800_000]);
    advance(600_000);
    statuses.set(1, signedIn(START + 2_400_000));
    notifier.changed();
    expect(send).not.toHaveBeenCalled();
    expect(pending()).toEqual([2_400_000]);
  });

  it('sends the signed-out status when the session expires', () => {
    const { notifier, statuses, send, advance, pending } = setup();
    statuses.set(1, signedIn(START + 1_800_000));
    notifier.follow(1, signedIn(START + 1_800_000));
    advance(1_799_999);
    expect(send).not.toHaveBeenCalled();
    statuses.set(1, signedOut);
    advance(1);
    expect(send).toHaveBeenCalledExactlyOnceWith(1, signedOut);
    expect(pending()).toEqual([]);
  });

  it('sends a changed sign-in requirement or account setup', () => {
    const { notifier, statuses, send } = setup();
    notifier.follow(1, { ...signedOut, enabled: false, setupRequired: true });
    statuses.set(1, signedOut);
    notifier.changed();
    expect(send).toHaveBeenCalledExactlyOnceWith(1, signedOut);
  });

  it('stops following a window that is gone', () => {
    const { notifier, statuses, send } = setup();
    send.mockReturnValueOnce(false);
    notifier.follow(1, signedOut);
    statuses.set(1, signedIn(START + 1_800_000));
    notifier.changed();
    statuses.set(1, signedOut);
    notifier.changed();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('cancels the pending expiry check when the window closes', () => {
    const { notifier, pending } = setup();
    notifier.follow(1, signedIn(START + 1000));
    expect(pending()).toEqual([1000]);
    notifier.unfollow(1);
    expect(pending()).toEqual([]);
  });

  it('replaces the expiry check when a window reads its status again', () => {
    const { notifier, pending } = setup();
    notifier.follow(1, signedIn(START + 1_800_000));
    notifier.follow(1, signedIn(START + 1_900_000));
    expect(pending()).toEqual([1_900_000]);
  });
});
