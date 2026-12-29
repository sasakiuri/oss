// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { LaneVistaRefreshQueue } from '@/main/modules/vista/infra/LaneVistaRefreshQueue';

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

describe('LaneVistaRefreshQueue', () => {
  it('keeps a failed capture visible until the next queued capture succeeds', async () => {
    const active = gate();
    const first = gate();
    const activeAgain = gate();
    const second = gate();
    const calls: (readonly string[] | null)[] = [];
    const queue = new LaneVistaRefreshQueue(async (ids) => {
      calls.push(ids ? [...ids] : null);
      if (calls.length === 1) {
        active.open();
        await first.wait;
        throw new Error('offline');
      }
      activeAgain.open();
      await second.wait;
    });
    const initial = queue.refresh('first');
    expect(queue.refresh('first')).toBe(initial);
    expect(queue.refresh('second')).toBe(initial);
    await active.wait;
    const next = queue.refresh('third');
    expect(next).not.toBe(initial);
    expect(queue.refresh()).toBe(next);
    expect(queue.refresh('fourth')).toBe(next);
    first.open();
    await expect(initial).rejects.toThrow('offline');
    await activeAgain.wait;
    expect(calls).toEqual([['first', 'second'], null]);
    expect(queue.error).toBe('offline');
    second.open();
    await next;
    expect(queue.error).toBeNull();
  });

  it('allows a running write to finish but skips work queued before or after disposal', async () => {
    const started = gate();
    const writing = gate();
    const capture = vi.fn(async () => {
      started.open();
      await writing.wait;
    });
    const queue = new LaneVistaRefreshQueue(capture);
    const active = queue.refresh();
    await started.wait;
    const queued = queue.refresh('pending');
    queue.dispose();
    await queue.refresh();
    writing.open();
    await Promise.all([active, queued]);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(queue.error).toBeNull();
  });
});
