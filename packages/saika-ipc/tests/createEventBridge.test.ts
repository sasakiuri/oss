// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { defineEvent, defineEventContract } from '../src/index';
import { createEventBridge } from '../src/preload';

const mockOn = vi.fn();
const mockRemoveListener = vi.fn();
const ipcRenderer = { on: mockOn, removeListener: mockRemoveListener };

describe('createEventBridge', () => {
  beforeEach(() => {
    mockOn.mockReset();
    mockRemoveListener.mockReset();
  });

  it('should create bridge with correct keys from event contract', () => {
    const contract = defineEventContract('test', {
      itemCreated: defineEvent(z.object({ id: z.string() })),
      itemDeleted: defineEvent(z.object({ id: z.string() })),
    });

    const bridge = createEventBridge(ipcRenderer, contract, 'received');

    expect(bridge).toHaveProperty('itemCreated');
    expect(bridge).toHaveProperty('itemDeleted');
    expect(typeof bridge.itemCreated).toBe('function');
    expect(typeof bridge.itemDeleted).toBe('function');
  });

  it('should call ipcRenderer.on when subscribing', () => {
    const contract = defineEventContract('evt', {
      update: defineEvent(z.object({ value: z.number() })),
    });

    const bridge = createEventBridge(ipcRenderer, contract, 'received');
    const callback = vi.fn();

    bridge.update(callback);

    expect(mockOn).toHaveBeenCalledTimes(1);
    expect(mockOn).toHaveBeenCalledWith('evt:update', expect.any(Function));
  });

  it('subscribes to a declared Object key using its own channel and listener', () => {
    const contract = defineEventContract('desk', {
      ['__proto__']: defineEvent(z.string(), { channel: 'desk:changed' }),
    });
    const bridge = createEventBridge(ipcRenderer, contract, 'received');
    expect(Object.keys(contract.channels)).toEqual(['__proto__']);
    expect(Object.keys(bridge)).toEqual(['__proto__']);
    const off = bridge.__proto__(vi.fn());
    expect(mockOn).toHaveBeenCalledWith('desk:changed', expect.any(Function));
    off();
    expect(mockRemoveListener).toHaveBeenCalledWith('desk:changed', mockOn.mock.calls[0]![1]);
  });

  it('does not return the native event source from the unsubscribe callback', () => {
    const contract = defineEventContract('desk', { changed: defineEvent(z.string()) });
    mockRemoveListener.mockReturnValueOnce(ipcRenderer);
    const off = createEventBridge(ipcRenderer, contract, 'parsed').changed(vi.fn());
    expect(off()).toBeUndefined();
  });

  it('should use channel override when specified', () => {
    const contract = defineEventContract('evt', {
      custom: defineEvent(z.object({ data: z.string() }), { channel: 'custom:event' }),
    });

    const bridge = createEventBridge(ipcRenderer, contract, 'received');
    bridge.custom(vi.fn());

    expect(mockOn).toHaveBeenCalledWith('custom:event', expect.any(Function));
  });

  it('should return an unsubscribe function', () => {
    const contract = defineEventContract('evt', {
      notify: defineEvent(z.object({ msg: z.string() })),
    });

    const bridge = createEventBridge(ipcRenderer, contract, 'received');
    const unsub = bridge.notify(vi.fn());

    expect(typeof unsub).toBe('function');
  });

  it('should call ipcRenderer.removeListener on unsubscribe', () => {
    const contract = defineEventContract('evt', {
      notify: defineEvent(z.object({ msg: z.string() })),
    });

    const bridge = createEventBridge(ipcRenderer, contract, 'received');
    const unsub = bridge.notify(vi.fn());

    unsub();

    expect(mockRemoveListener).toHaveBeenCalledTimes(1);
    expect(mockRemoveListener).toHaveBeenCalledWith('evt:notify', expect.any(Function));
  });

  it('should pass the same handler reference to on and removeListener', () => {
    const contract = defineEventContract('evt', {
      data: defineEvent(z.object({ x: z.number() })),
    });

    const bridge = createEventBridge(ipcRenderer, contract, 'received');
    const unsub = bridge.data(vi.fn());

    const registeredHandler = mockOn.mock.calls[0]![1];
    unsub();
    const removedHandler = mockRemoveListener.mock.calls[0]![1];

    expect(registeredHandler).toBe(removedHandler);
  });

  it('should forward data from IPC event to callback', () => {
    const contract = defineEventContract('evt', {
      received: defineEvent(z.object({ value: z.number() })),
    });

    const bridge = createEventBridge(ipcRenderer, contract, 'received');
    const callback = vi.fn();

    bridge.received(callback);

    // Simulate IPC event delivery
    const handler = mockOn.mock.calls[0]![1] as (event: unknown, data: unknown) => void;
    const fakeEvent = {};
    handler(fakeEvent, { value: 99 });

    expect(callback).toHaveBeenCalledWith({ value: 99 });
  });

  it('should handle multiple event subscriptions independently', () => {
    const contract = defineEventContract('evt', {
      alpha: defineEvent(z.object({ a: z.string() })),
      beta: defineEvent(z.object({ b: z.number() })),
    });

    const bridge = createEventBridge(ipcRenderer, contract, 'received');
    const cbAlpha = vi.fn();
    const cbBeta = vi.fn();

    const unsubAlpha = bridge.alpha(cbAlpha);
    const unsubBeta = bridge.beta(cbBeta);

    expect(mockOn).toHaveBeenCalledTimes(2);

    unsubAlpha();
    expect(mockRemoveListener).toHaveBeenCalledTimes(1);
    expect(mockRemoveListener).toHaveBeenCalledWith('evt:alpha', expect.any(Function));

    unsubBeta();
    expect(mockRemoveListener).toHaveBeenCalledTimes(2);
    expect(mockRemoveListener).toHaveBeenCalledWith('evt:beta', expect.any(Function));
  });

  describe('payload validation', () => {
    const contract = defineEventContract('evt', {
      update: defineEvent(z.object({ value: z.number() })),
    });

    function subscribe() {
      const callback = vi.fn();
      createEventBridge(ipcRenderer, contract, 'received').update(callback);
      const listener = mockOn.mock.calls[0]![1] as (event: unknown, data: unknown) => void;
      return { callback, listener };
    }

    it('passes a payload that matches the event schema on as received', () => {
      const { callback, listener } = subscribe();
      const payload = { value: 3 };

      listener({}, payload);

      expect(callback).toHaveBeenCalledExactlyOnceWith(payload);
      expect(callback.mock.calls[0]![0]).toBe(payload);
    });

    it.each([[{ value: 'three' }], [{}], [null], [undefined], ['<img src=x onerror=alert(1)>']])(
      'logs and drops the invalid payload %j',
      (payload) => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
          const { callback, listener } = subscribe();

          listener({}, payload);

          expect(callback).not.toHaveBeenCalled();
          expect(consoleError).toHaveBeenCalledExactlyOnceWith('[IPC] Ignored invalid event payload for "evt:update"', {
            issueCount: 1,
          });
        } finally {
          consoleError.mockRestore();
        }
      },
    );
  });
});

it.each(['received', 'parsed'] as const)(
  'isolates a throwing event transform and keeps the subscription (%s)',
  (mode) => {
    const schema = z.string().transform((value) => new Date(value).toISOString());
    const contract = defineEventContract('test', { date: defineEvent(schema) });
    const source = { on: vi.fn(), removeListener: vi.fn() };
    const callback = vi.fn();
    const off = createEventBridge(source, contract, mode).date(callback);
    const listener = source.on.mock.calls[0]![1];
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      listener(null, 'not a date');
      expect(callback).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledExactlyOnceWith('[IPC] Ignored invalid event payload for "test:date"', {
        issueCount: 1,
      });
      listener(null, '2026-08-29');
      expect(callback).toHaveBeenCalledExactlyOnceWith(mode === 'parsed' ? '2026-08-29T00:00:00.000Z' : '2026-08-29');
      callback.mockImplementationOnce(() => {
        throw new Error('Subscriber failed');
      });
      expect(() => listener(null, '2026-08-29')).toThrow('Subscriber failed');
      expect(log).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
      off();
    }
    expect(source.removeListener).toHaveBeenCalledExactlyOnceWith('test:date', listener);
  },
);

it('distinguishes the input and output of a transforming event schema', () => {
  const contract = defineEventContract('test', { value: defineEvent(z.string().transform((value) => value.length)) });
  const source = { on: vi.fn(), removeListener: vi.fn() };
  const callback = vi.fn<(value: number) => void>();
  const received = vi.fn<(value: string) => void>();
  createEventBridge(source, contract, 'parsed').value(callback);
  createEventBridge(source, contract, 'received').value(received);
  source.on.mock.calls[0]![1](null, 'abc');
  source.on.mock.calls[1]![1](null, 'abc');
  expect(callback).toHaveBeenCalledExactlyOnceWith(3);
  expect(received).toHaveBeenCalledExactlyOnceWith('abc');
});
