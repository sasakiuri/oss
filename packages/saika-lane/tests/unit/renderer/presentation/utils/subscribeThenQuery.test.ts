// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { latestOf, subscribeThenQuery } from '@/renderer/presentation/utils/subscribeThenQuery';

function source() {
  const listeners = new Set<(value: string) => void>();
  let resolve: (value: string) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const order: string[] = [];
  return {
    order,
    listeners,
    subscribe: vi.fn((listener: (value: string) => void) => {
      order.push('subscribe');
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    query: vi.fn(() => {
      order.push('query');
      return new Promise<string>((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
      });
    }),
    emit: (value: string) => listeners.forEach((listener) => listener(value)),
    reply: async (value: string) => {
      resolve(value);
      await Promise.resolve();
    },
    fail: async (error: unknown) => {
      reject(error);
      await Promise.resolve();
    },
  };
}

describe('subscribeThenQuery', () => {
  it('subscribes before it queries', () => {
    const live = source();
    subscribeThenQuery(live.subscribe, live.query, { onEvent: vi.fn(), onReply: vi.fn() });
    expect(live.order).toEqual(['subscribe', 'query']);
  });

  it('delivers a reply that no event preceded as current', async () => {
    const live = source();
    const onReply = vi.fn();
    subscribeThenQuery(live.subscribe, live.query, { onEvent: vi.fn(), onReply });
    await live.reply('snapshot');
    expect(onReply).toHaveBeenCalledExactlyOnceWith('snapshot', false);
  });

  it('marks a reply superseded when an event arrived after the query started', async () => {
    const live = source();
    const onEvent = vi.fn();
    const onReply = vi.fn();
    subscribeThenQuery(live.subscribe, live.query, { onEvent, onReply });
    live.emit('event');
    await live.reply('older snapshot');
    expect(onEvent).toHaveBeenCalledExactlyOnceWith('event');
    expect(onReply).toHaveBeenCalledExactlyOnceWith('older snapshot', true);
  });

  it('delivers events after the reply', async () => {
    const live = source();
    const onEvent = vi.fn();
    subscribeThenQuery(live.subscribe, live.query, { onEvent, onReply: vi.fn() });
    await live.reply('snapshot');
    live.emit('event');
    expect(onEvent).toHaveBeenCalledExactlyOnceWith('event');
  });

  it('ignores an event that a late unsubscription still delivers', () => {
    const onEvent = vi.fn();
    let listener: (value: string) => void = () => undefined;
    const dispose = subscribeThenQuery(
      (subscribed: (value: string) => void) => {
        listener = subscribed;
        return () => undefined;
      },
      () => new Promise<string>(() => undefined),
      { onEvent, onReply: vi.fn() },
    );
    dispose();
    listener('event');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('delivers neither a reply, an error nor an event after disposal', async () => {
    const replied = source();
    const failed = source();
    const handlers = { onEvent: vi.fn(), onReply: vi.fn(), onError: vi.fn() };
    subscribeThenQuery(replied.subscribe, replied.query, handlers)();
    subscribeThenQuery(failed.subscribe, failed.query, handlers)();
    replied.emit('event');
    await replied.reply('snapshot');
    await failed.fail(new Error('failed'));
    expect(handlers.onEvent).not.toHaveBeenCalled();
    expect(handlers.onReply).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it('reports a failed query while subscribed', async () => {
    const live = source();
    const onError = vi.fn();
    const error = new Error('unavailable');
    subscribeThenQuery(live.subscribe, live.query, { onEvent: vi.fn(), onReply: vi.fn(), onError });
    await live.fail(error);
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
  });
});

describe('latestOf', () => {
  it('applies events and a current reply, and drops a superseded reply', async () => {
    const current = source();
    const outdated = source();
    const applied: string[] = [];
    subscribeThenQuery(
      current.subscribe,
      current.query,
      latestOf((value: string) => applied.push(value)),
    );
    await current.reply('snapshot');
    current.emit('later event');
    subscribeThenQuery(
      outdated.subscribe,
      outdated.query,
      latestOf((value: string) => applied.push(value)),
    );
    outdated.emit('newer event');
    await outdated.reply('older snapshot');
    expect(applied).toEqual(['snapshot', 'later event', 'newer event']);
  });
});
