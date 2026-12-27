// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { LaneSafetyStopService } from '@/main/modules/safety-stop/application/LaneSafetyStopService';
import type { ILaneSafetyStopRepository } from '@/main/modules/safety-stop/domain/ILaneSafetyStopRepository';
import type {
  LaneSafetyStopState,
  LaneSafetyTimerSnapshot,
} from '@/main/modules/safety-stop/domain/LaneSafetyStopState';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

const STOP_ID = '77777777-7777-4777-8777-777777777777';

function repository(): ILaneSafetyStopRepository & { current: LaneSafetyStopState | null } {
  return {
    current: null,
    getCurrent() {
      return this.current;
    },
    appendStopped(state) {
      this.current = state;
    },
    appendTimerFrozen(_id: string, snapshot: LaneSafetyTimerSnapshot) {
      this.current = this.current!.withTimerSnapshot(snapshot);
    },
    appendCleared(state) {
      this.current = state;
    },
  };
}

function eventBus(): IEventBus {
  return { emit: vi.fn(), on: vi.fn(() => () => undefined) } as unknown as IEventBus;
}

describe('LaneSafetyStopService', () => {
  it('persists the fail-safe latch before waiting for timer capture', async () => {
    const repo = repository();
    let releaseFreeze!: (snapshot: LaneSafetyTimerSnapshot) => void;
    const freeze = vi.fn(
      () =>
        new Promise<LaneSafetyTimerSnapshot>((resolve) => {
          releaseFreeze = resolve;
        }),
    );
    const bus = eventBus();
    const service = new LaneSafetyStopService(repo, { freeze }, bus);

    const activation = service.activate({
      safetyStopId: STOP_ID,
      reason: 'Person forward of firing line',
      issuedBy: 'CRO One',
      issuedAt: new Date('2026-09-01T01:00:00Z'),
    });
    await vi.waitFor(() => expect(service.isStopped()).toBe(true));
    expect(repo.current).toMatchObject({ status: 'STOPPED', safetyStopId: STOP_ID, timerSnapshot: null });

    releaseFreeze({
      competitionId: '22222222-2222-4222-8222-222222222222',
      remainingSeconds: 287,
      totalSeconds: 600,
      frozenAt: new Date('2026-09-01T01:00:01Z'),
    });
    await expect(activation).resolves.toMatchObject({
      status: 'STOPPED',
      timerSnapshot: { remainingSeconds: 287, totalSeconds: 600 },
    });
    expect(bus.emit).toHaveBeenCalledTimes(2);
  });

  it('warns without confirming a stop when the ledger cannot record the request', async () => {
    const repo = repository();
    const write = vi.spyOn(repo, 'appendStopped').mockImplementationOnce(() => {
      throw new Error('database or disk is full');
    });
    const bus = eventBus();
    const freeze = vi.fn().mockResolvedValue(null);
    const service = new LaneSafetyStopService(repo, { freeze }, bus);
    const request = { safetyStopId: STOP_ID, issuedAt: new Date(), reason: 'Evacuation drill', issuedBy: 'Official' };

    await expect(service.activate(request)).rejects.toMatchObject({ code: 'STOP_REQUEST_UNRECORDED' });
    expect(bus.emit).toHaveBeenCalledWith(
      expect.objectContaining({ state: expect.objectContaining({ status: 'STOP_REQUEST_UNRECORDED' }) }),
    );
    expect(service.isStopped()).toBe(true);
    expect(service.getState()).toBeNull();
    expect(freeze).not.toHaveBeenCalled();
    await expect(
      service.clear({
        safetyStopId: STOP_ID,
        clearedAt: new Date(),
        clearedBy: 'Official',
        clearanceReason: 'Reviewed',
        confirmedSafe: true,
      }),
    ).rejects.toThrow(/unrecorded/i);
    await expect(service.activate(request)).resolves.toMatchObject({ status: 'STOPPED' });
    expect(write).toHaveBeenCalledTimes(2);
    expect(service.unrecordedStop).toBeUndefined();
  });

  it('keeps STOP latched until a matching clearance can close the firing windows', async () => {
    const repo = repository();
    const bus = eventBus();
    const service = new LaneSafetyStopService(repo, { freeze: vi.fn().mockResolvedValue(null) }, bus);
    const stopped = await service.activate({
      safetyStopId: STOP_ID,
      issuedAt: new Date(),
      reason: 'Emergency',
      issuedBy: 'Official',
    });
    const clearance = {
      safetyStopId: STOP_ID,
      clearedAt: new Date(),
      clearanceReason: 'Inspected',
      clearedBy: 'Official',
      confirmedSafe: true as const,
    };
    const close = vi.fn().mockImplementationOnce(() => {
      throw new Error('Cannot close window');
    });
    await expect(service.clear({ ...clearance, safetyStopId: 'another-stop' }, close)).rejects.toThrow(
      'does not match',
    );
    expect(close).not.toHaveBeenCalled();
    await expect(service.clear(clearance, close)).rejects.toThrow('Cannot close window');
    expect(close).toHaveBeenCalledWith(stopped);
    expect(service.isStopped()).toBe(true);
    expect(repo.current).toBe(stopped);
    expect(bus.emit).toHaveBeenCalledOnce();

    await expect(service.clear(clearance, close)).resolves.toMatchObject({ status: 'CLEAR' });
    await service.clear(clearance, close);
    expect(close).toHaveBeenCalledTimes(2);
    expect(bus.emit).toHaveBeenCalledTimes(2);
  });

  it('requires matching explicit clearance and never resumes a timer', async () => {
    const repo = repository();
    const freeze = vi.fn().mockResolvedValue(null);
    const service = new LaneSafetyStopService(repo, { freeze }, eventBus());
    await service.activate({
      safetyStopId: STOP_ID,
      reason: 'Emergency',
      issuedBy: 'CRO One',
      issuedAt: new Date('2026-09-01T01:00:00Z'),
    });

    await expect(
      service.clear({
        safetyStopId: '88888888-8888-4888-8888-888888888888',
        clearanceReason: 'Inspected',
        clearedBy: 'CRO One',
        clearedAt: new Date('2026-09-01T01:05:00Z'),
        confirmedSafe: true,
      }),
    ).rejects.toThrow('does not match');

    await expect(
      service.clear({
        safetyStopId: STOP_ID,
        clearanceReason: 'Range inspected and all firearms unloaded',
        clearedBy: 'CRO One',
        clearedAt: new Date('2026-09-01T01:05:00Z'),
        confirmedSafe: true,
      }),
    ).resolves.toMatchObject({ status: 'CLEAR', clearanceReason: 'Range inspected and all firearms unloaded' });
    expect(freeze).toHaveBeenCalledTimes(1);
  });
});
