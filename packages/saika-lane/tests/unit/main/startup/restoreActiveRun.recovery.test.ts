// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { LaneInterruptionRecord } from '@/main/modules/competition-interruption/domain/LaneInterruptionRecord';
import { ActiveRunStartup } from '@/main/startup/restoreActiveRun';

import { activeRunFixture as fixture, saveClock } from '../../../helpers/activeRunFixture';
import { buildScore } from '../../../helpers/factories';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({ error: vi.fn(), warn: vi.fn(), debug: vi.fn() }),
}));

describe('saved run recovery and concurrent startup requests', () => {
  it.each([
    ['pending transfer', 'Complete the pending reserve transfer before restoring the run'],
    ['missing', 'Saved Director competition run is missing'],
    ['unfinished', 'Director membership has no matching active competition'],
  ])('does not recreate a joined run without an active pointer (%s)', async (reason, error) => {
    const rig = await fixture(true);
    await rig.competitions.clearActivePointer();
    if (reason !== 'unfinished') await rig.competitions.delete(rig.active.id);
    const startup = new ActiveRunStartup({ ...rig.deps, transferPending: () => reason === 'pending transfer' });
    expect(await startup.restore()).toMatchObject({
      status: 'ERROR',
      error,
      competitionId: null,
      canFinish: false,
      canSetAside: false,
    });
    expect(rig.createCompetition).not.toHaveBeenCalled();
    expect(rig.restoreIndependentWorkflows).not.toHaveBeenCalled();
  });

  it('requires a newly created run to have been persisted before restoring workflows', async () => {
    const rig = await fixture();
    await rig.competitions.delete(rig.active.id);
    rig.createCompetition.mockResolvedValueOnce(undefined);
    expect(await rig.startup.restore()).toMatchObject({
      status: 'ERROR',
      error: 'The startup competition was not saved',
      canSetAside: false,
      canFinish: false,
    });
    expect(rig.restoreIndependentWorkflows).not.toHaveBeenCalled();
    expect(await rig.startup.restore()).toMatchObject({ status: 'READY', competitionId: 'new' });
  });

  it('preserves recovery options if the session disappears after the run is identified', async () => {
    const rig = await fixture();
    vi.mocked(rig.sessions.findById).mockResolvedValueOnce(rig.session).mockResolvedValueOnce(null);
    expect(await rig.startup.restore()).toMatchObject({
      status: 'ERROR',
      error: `Saved session ${rig.session.id} is missing`,
      competitionId: rig.active.id,
      canFinish: true,
      canSetAside: false,
    });
    expect(rig.restoreIndependentWorkflows).not.toHaveBeenCalled();
  });

  it('rejects an interruption from another competition before consuming the saved clock', async () => {
    const rig = await fixture();
    const clock = saveClock(rig, 2000);
    vi.spyOn(rig.interruptions, 'get').mockReturnValueOnce(
      LaneInterruptionRecord.create({
        competitionId: 'another',
        interruptionId: 'another-stop',
        status: 'PAUSED',
        pausedAt: new Date(),
        capturedAt: new Date(),
        capturedRemainingSeconds: 10,
        capturedTotalSeconds: 4500,
      }),
    );
    expect(await rig.startup.restore()).toMatchObject({
      status: 'ERROR',
      error: 'The saved interruption belongs to a different competition',
      canFinish: true,
    });
    expect(rig.storage.get('competitionClock')).toEqual(clock);
    expect(rig.restoreIndependentWorkflows).not.toHaveBeenCalled();
  });

  it.each(['currentStageIndex', 'currentSeriesIndex'])(
    'keeps an out-of-range %s available to set aside',
    async (field) => {
      const rig = await fixture();
      const saved = rig.storage.get<Record<string, unknown>>('competition:run')!;
      const invalid = { ...saved, [field]: 999 };
      rig.storage.set('competition:run', invalid);
      expect(await rig.startup.restore()).toMatchObject({
        status: 'ERROR',
        error: 'The saved competition configuration cannot be reconstructed',
        competitionId: rig.active.id,
        sessionId: rig.session.id,
        canSetAside: true,
        canFinish: false,
      });
      expect(rig.restoreIndependentWorkflows).not.toHaveBeenCalled();
      expect(rig.createCompetition).not.toHaveBeenCalled();
      await rig.startup.setAsideSavedRun();
      expect(rig.storage.get('competition:run')).toEqual(invalid);
    },
  );

  it('waits for recovery before reporting the first shot in this competition, stage and series', async () => {
    const rig = await fixture(true);
    const position = {
      competitionId: rig.active.id,
      stageIndex: rig.active.currentStageIndex,
      seriesIndex: rig.active.currentSeriesIndex,
    };
    let session = rig.session;
    for (const competitionContext of [
      { ...position, competitionId: 'other' },
      { ...position, stageIndex: 0 },
      { ...position, seriesIndex: 1 },
      position,
      position,
    ])
      session = session.recordShot(null, buildScore(), new Date(), undefined, false, undefined, { competitionContext });
    vi.mocked(rig.sessions.findById).mockResolvedValue(session);
    const first = rig.startup.restore();
    const pending = rig.startup.snapshot();
    for (const state of await Promise.all([first, pending])) {
      expect(state).toMatchObject({ status: 'READY', competitionId: rig.active.id, currentSeriesStartIndex: 3 });
    }
    expect(rig.restoreIndependentWorkflows).toHaveBeenCalledOnce();
  });

  it('stores a clock loss during startup once and reuses it for the matching resume event', async () => {
    const rig = await fixture(true);
    const startup = rig.startup.restore();
    expect(rig.startup.timingReady('suspend')).toBe(false);
    await startup;
    await vi.advanceTimersByTimeAsync(0);
    const loss = rig.interruptions.get(rig.active.id);
    expect(loss).toMatchObject({ restartHold: true, clockContinuityLost: true, remainingTimeVerified: false });
    expect(rig.startup.timingReady('resume')).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(rig.interruptions.get(rig.active.id)?.interruptionId).toBe(loss!.interruptionId);
    expect(await rig.startup.snapshot()).toMatchObject({ status: 'READY', timingRecoveryRequired: true });
  });

  it('keeps timing disabled when the clock loss could not be saved', async () => {
    const rig = await fixture();
    saveClock(rig, 9000);
    expect(await rig.startup.restore()).toMatchObject({ status: 'READY' });
    const hold = vi
      .spyOn(rig.interruptions, 'holdAfterRestart')
      .mockRejectedValueOnce(new Error('Storage unavailable'));
    expect(rig.startup.timingReady('suspend')).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(hold).toHaveBeenCalledWith(expect.objectContaining({ id: rig.active.id }), 9, false, true);
    expect(rig.startup.timingReady()).toBe(false);
    expect(await rig.startup.snapshot()).toMatchObject({ status: 'READY', timingRecoveryRequired: true });
  });

  it('does not open an interruption on a finished run after a wall clock change', async () => {
    const rig = await fixture(true);
    await rig.competitions.save(rig.active.finish());
    expect(await rig.startup.restore()).toMatchObject({ status: 'READY' });
    const hold = vi.spyOn(rig.interruptions, 'holdAfterRestart');
    vi.setSystemTime(Date.now() + 6000);
    expect(rig.startup.timingReady()).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(hold).not.toHaveBeenCalled();
    expect(rig.startup.timingReady()).toBe(true);
  });

  it('isolates an auto-connect failure after recovery from the ready state and other callbacks', async () => {
    const rig = await fixture(true);
    const first = vi.fn().mockRejectedValue(new Error('Device unavailable'));
    const next = vi.fn().mockResolvedValue(undefined);
    rig.startup.afterReady(first);
    rig.startup.afterReady(next);
    expect(await rig.startup.restore()).toMatchObject({ status: 'READY' });
    expect(first).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
    expect(rig.startup.isReady()).toBe(true);
  });
});
