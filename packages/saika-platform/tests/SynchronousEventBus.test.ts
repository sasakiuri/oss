// SPDX-License-Identifier: Apache-2.0
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import { SynchronousEventBus } from '../src/SynchronousEventBus';

interface Events {
  started: { type: 'started'; lane: number };
  stopped: { type: 'stopped'; reason: string };
}

const started: Events['started'] = { type: 'started', lane: 3 };
const stopped: Events['stopped'] = { type: 'stopped', reason: 'Complete' };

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
    class ResettableBus extends SynchronousEventBus<Events> {
      clear() {
        this.clearListeners();
      }
    }
    const bus = new ResettableBus(vi.fn());
    const handler = vi.fn();
    const unsubscribe = bus.on('started', handler);
    bus.on('stopped', handler);
    bus.clear();
    unsubscribe();
    bus.emit(started);
    bus.emit(stopped);
    expect(handler).not.toHaveBeenCalled();
  });
});
