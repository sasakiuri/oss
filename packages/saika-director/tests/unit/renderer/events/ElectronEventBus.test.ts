// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { ElectronEventBus } from '@/renderer/events/ElectronEventBus';
import type { EventBus } from '@/renderer/events/EventBus';
import type { IpcEvents } from '@/shared/ipc/contracts';
import type { ElectronAPI } from '@/shared/types/ElectronAPI';

vi.mock('@/shared/logging', () => ({
  Logger: { create: () => ({ debug: vi.fn() }) },
}));

function setup() {
  const on = {
    laneTimerTick: vi.fn<ElectronAPI['on']['laneTimerTick']>(() => vi.fn()),
    laneTimerExpired: vi.fn<ElectronAPI['on']['laneTimerExpired']>(() => vi.fn()),
  };
  vi.stubGlobal('electronAPI', { on });
  const bus = new ElectronEventBus();
  return { bus, on };
}

describe('ElectronEventBus', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns the unsubscribe function for the requested event', () => {
    const { bus } = setup();
    expect(bus.subscribe('laneTimerTick', vi.fn())).toBeTypeOf('function');
  });

  it('passes the original handler to the matching preload subscription', () => {
    const { bus, on } = setup();
    const handler = vi.fn();
    bus.subscribe('laneTimerTick', handler);
    expect(on.laneTimerTick).toHaveBeenCalledExactlyOnceWith(handler);
    expect(on.laneTimerExpired).not.toHaveBeenCalled();
  });

  it('preserves the inferred payload when subscribing through the event bus interface', () => {
    const { bus, on } = setup();
    const events: EventBus = bus;
    const remaining: number[] = [];
    events.subscribe('laneTimerTick', (tick) => {
      expectTypeOf(tick).toEqualTypeOf<IpcEvents['laneTimerTick']>();
      remaining.push(tick.remainingTime);
    });
    on.laneTimerTick.mock.calls[0]![0]({ laneId: 'lane-2', phase: 'ACTIVE', remainingTime: 41 });
    expect(remaining).toEqual([41]);
  });

  it('calls the IPC unsubscribe function', () => {
    const { bus, on } = setup();
    const release = vi.fn();
    on.laneTimerTick.mockReturnValueOnce(release);
    const unsubscribe = bus.subscribe('laneTimerTick', vi.fn());
    unsubscribe();
    expect(release).toHaveBeenCalledOnce();
  });

  it('releases a listener only once even if unsubscribe is repeated', () => {
    const { bus, on } = setup();
    const release = vi.fn();
    on.laneTimerTick.mockReturnValueOnce(release);
    const unsubscribe = bus.subscribe('laneTimerTick', vi.fn());
    unsubscribe();
    unsubscribe();
    expect(release).toHaveBeenCalledOnce();
  });

  it('leaves other listeners for the same or different events subscribed', () => {
    const { bus, on } = setup();
    const first = vi.fn();
    const second = vi.fn();
    const expired = vi.fn();
    on.laneTimerTick.mockReturnValueOnce(first).mockReturnValueOnce(second);
    on.laneTimerExpired.mockReturnValueOnce(expired);
    const unsubscribe = bus.subscribe('laneTimerTick', vi.fn());
    bus.subscribe('laneTimerTick', vi.fn());
    bus.subscribe('laneTimerExpired', vi.fn());
    unsubscribe();
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    expect(expired).not.toHaveBeenCalled();
  });
});
