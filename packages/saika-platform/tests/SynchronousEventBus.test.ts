// SPDX-License-Identifier: Apache-2.0
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import { SynchronousEventBus } from '../src/SynchronousEventBus';

interface Events {
  started: { type: 'started'; lane: number };
  stopped: { type: 'stopped'; reason: string };
}

const started: Events['started'] = { type: 'started', lane: 3 };
const stopped: Events['stopped'] = { type: 'stopped', reason: 'Complete' };

class ResettableBus extends SynchronousEventBus<Events> {
  clear() {
    this.clearListeners();
  }
}

describe('SynchronousEventBus', () => {
  it('pairs each name with its payload and passes along the original event', () => {
    const bus = new SynchronousEventBus<Events>(vi.fn());
    const received: Events['started'][] = [];
    bus.on('started', (event) => {
      expectTypeOf(event).toEqualTypeOf<Events['started']>();
      received.push(event);
    });
    bus.emit(stopped);
    bus.emit(started);
    expect(received).toHaveLength(1);
    expect(received[0]).toBe(started);
    expectTypeOf<Parameters<typeof bus.on>[0]>().toEqualTypeOf<keyof Events>();
    expectTypeOf<Parameters<typeof bus.emit>[0]>().toEqualTypeOf<Events[keyof Events]>();
  });

  it('keeps one subscription per function and name, removable by either disposer', () => {
    const bus = new SynchronousEventBus<Events>(vi.fn());
    const handler = vi.fn();
    const first = bus.on('started', handler);
    const second = bus.on('started', handler);
    bus.on('stopped', handler);
    bus.emit(started);
    second();
    bus.emit(started);
    first();
    bus.emit(stopped);
    expect(handler.mock.calls).toEqual([[started], [stopped]]);
  });

  it('observes removals and additions during dispatch, including a nested emission', () => {
    const bus = new SynchronousEventBus<Events>(vi.fn());
    const order: string[] = [];
    bus.on('started', () => {
      order.push('first');
      unsubscribe();
      bus.on('started', () => order.push('added'));
      bus.emit(stopped);
    });
    const unsubscribe = bus.on('started', () => order.push('removed'));
    bus.on('started', () => order.push('last'));
    bus.on('stopped', () => order.push('nested'));
    bus.emit(started);
    expect(order).toEqual(['first', 'nested', 'last', 'added']);
  });

  it('runs a listener at most once per emission even if it unsubscribes and registers itself again', () => {
    const bus = new SynchronousEventBus<Events>(vi.fn());
    const seen: number[] = [];
    const listener = (event: Events['started']) => {
      seen.push(event.lane);
      unsubscribe();
      // Bound the test even if the same callback keeps moving to the end of the live collection.
      if (seen.length < 4) unsubscribe = bus.on('started', listener);
    };
    let unsubscribe = bus.on('started', listener);
    bus.emit(started);
    bus.emit({ ...started, lane: 4 });
    expect(seen).toEqual([3, 4]);
  });

  it('does not let either disposer for an old registration remove a new one', () => {
    const bus = new SynchronousEventBus<Events>(vi.fn());
    const listener = vi.fn();
    const first = bus.on('started', listener);
    const duplicate = bus.on('started', listener);
    first();
    const current = bus.on('started', listener);
    duplicate();
    first();
    bus.emit(started);
    current();
    bus.emit(started);
    expect(listener).toHaveBeenCalledExactlyOnceWith(started);
  });

  it('keeps delivery independent for nested events of the same type', () => {
    const bus = new SynchronousEventBus<Events>(vi.fn());
    const seen: number[] = [];
    bus.on('started', (event) => {
      if (event.lane === 3) bus.emit({ ...event, lane: 4 });
    });
    bus.on('started', (event) => seen.push(event.lane));
    bus.emit(started);
    expect(seen).toEqual([4, 3]);
  });

  it('reports each listener failure with its event and continues synchronously', () => {
    const report = vi.fn();
    const bus = new SynchronousEventBus<Events>(report);
    const error = new Error('failed listener');
    bus.on('started', () => {
      throw error;
    });
    const later = vi.fn();
    bus.on('started', later);
    bus.emit(started);
    expect(report).toHaveBeenCalledExactlyOnceWith(error, started);
    expect(report).toHaveBeenCalledBefore(later);
    expect(later).toHaveBeenCalledExactlyOnceWith(started);
  });

  it('allows applications to reset all names and dispose a previously registered handler', () => {
    const bus = new ResettableBus(vi.fn());
    const handler = vi.fn();
    const unsubscribe = bus.on('started', handler);
    bus.on('stopped', handler);
    bus.clear();
    const current = bus.on('started', handler);
    unsubscribe();
    bus.emit(started);
    bus.emit(stopped);
    current();
    expect(handler).toHaveBeenCalledExactlyOnceWith(started);
  });

  it('skips listeners removed by a reset during delivery', () => {
    const bus = new ResettableBus(vi.fn());
    const later = vi.fn();
    bus.on('started', () => bus.clear());
    bus.on('started', later);
    bus.emit(started);
    expect(later).not.toHaveBeenCalled();
  });
});
