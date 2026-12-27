// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectorMqttState } from '@/main/modules/mqtt/application/DirectorMqttState';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';
import type { LaneAssignmentPayload } from '@sasakiuri/saika-protocol/LaneAssignment';
import type { LaneScorePayload } from '@sasakiuri/saika-protocol/LaneScore';
import type { LaneCompetitionStatePayload } from '@sasakiuri/saika-protocol/LaneState';

const publishedAt = '2026-09-09T00:00:00.000Z';
function competition(competitionId = 'competition-1'): CompetitionStatePayload {
  return {
    competitionId,
    competitionTypeId: 'BR60S',
    competitionTypeName: 'Beam Rifle',
    discipline: 'BEAM_RIFLE_10M',
    roundName: 'Qualification',
    acc: 'DECIMAL',
    phase: 'MATCH',
    shotsPerSeries: 10,
    totalSeries: 6,
    totalShots: 60,
    laneIds: ['lane-1'],
    startedAt: null,
    finishedAt: null,
    publishedAt,
  };
}
function assignment(competitionId: string): LaneAssignmentPayload {
  return {
    competitionId,
    laneId: 'lane-1',
    athlete: { id: 'athlete-1', name: competitionId, startNumber: 1 },
    assignedAt: publishedAt,
    publishedAt,
  };
}
function laneState(commandId: string): LaneCompetitionStatePayload {
  return {
    competitionId: 'competition-1',
    laneId: 'lane-1',
    sessionId: 'session-1',
    phase: 'FINISHED',
    currentStage: { index: 1, name: 'Match', scored: true, totalSeries: 6 },
    currentSeries: { index: 5, shotsRecorded: 10, maxShots: 10 },
    finalSnapshotCommandId: commandId,
    publishedAt,
  };
}
function laneScore(commandId: string): LaneScorePayload {
  return {
    competitionId: 'competition-1',
    laneId: 'lane-1',
    sessionId: 'session-1',
    totalScoreX10: 0,
    totalShotCount: 0,
    acc: 'DECIMAL',
    stages: [],
    finalSnapshotCommandId: commandId,
    publishedAt,
  };
}

describe('DirectorMqttState', () => {
  afterEach(() => vi.useRealTimers());

  it('projects replayed Lane data only into its most recent competition', () => {
    const state = new DirectorMqttState(1000, vi.fn());
    state.updateCompetitionLane('competition-1', 'lane-1', { assignment: assignment('competition-1') });
    expect(state.getLane('lane-1')?.assignment).toBeNull();
    state.setCompetition(competition());
    state.projectCompetitionLaneData();
    expect(state.getLane('lane-1')?.assignment?.competitionId).toBe('competition-1');
    state.setCompetition({ ...competition('competition-2'), publishedAt: '2026-09-09T00:01:00.000Z' });
    state.updateCompetitionLane('competition-2', 'lane-1', { assignment: assignment('competition-2') });
    state.updateCompetitionLane('competition-1', 'lane-1', { assignment: null });
    expect(state.getLane('lane-1')?.assignment?.competitionId).toBe('competition-2');
    state.removeCompetition('competition-2');
    state.projectCompetitionLaneData();
    expect(state.getLane('lane-1')?.assignment).toBeNull();
    expect(state.getCompetitionIdForLane('lane-1')).toBe('competition-1');
  });

  it('breaks publication ties by competition ID without reordering new Lanes or retaining old owners', () => {
    const state = new DirectorMqttState(1000, vi.fn());
    state.setCompetition({ ...competition('b'), laneIds: ['lane-1', 'lane-2', 'shared'] });
    state.setCompetition({ ...competition('a'), laneIds: ['lane-1', 'lane-3', 'shared'] });
    for (const id of ['b', 'a']) state.updateCompetitionLane(id, 'lane-1', { assignment: assignment(id) });
    state.projectCompetitionLaneData();
    expect(state.getLanes().map((lane) => lane.laneId)).toEqual(['lane-1', 'lane-2', 'lane-3', 'shared']);
    expect(state.getLane('lane-1')?.assignment?.competitionId).toBe('a');
    state.setCompetition({ ...competition('a'), laneIds: [] });
    state.projectCompetitionLaneData();
    expect(state.getLane('lane-1')?.assignment?.competitionId).toBe('b');
    state.removeCompetition('b');
    state.projectCompetitionLaneData();
    expect(state.getLane('lane-1')?.assignment).toBeNull();
  });

  it('requires new final state and score for the current command and matching session', async () => {
    vi.useFakeTimers();
    const state = new DirectorMqttState(1000, vi.fn());
    state.setCompetition(competition());
    state.updateCompetitionLane('competition-1', 'lane-1', {
      competitionState: laneState('old'),
      score: laneScore('old'),
    });
    const baseline = state.captureCompetitionLaneSnapshotRevisions('competition-1', ['lane-1']);
    const settled = vi.fn();
    const result = state.waitForFreshFinalLaneSnapshots('competition-1', ['lane-1'], baseline, 'current').then(settled);
    state.updateCompetitionLane('competition-1', 'lane-1', {
      competitionState: laneState('current'),
      score: laneScore('old'),
    });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    state.updateCompetitionLane('competition-1', 'lane-1', {
      score: { ...laneScore('current'), sessionId: 'other-session' },
    });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    state.updateCompetitionLane('competition-1', 'lane-1', { score: laneScore('current') });
    await result;
    expect(settled).toHaveBeenCalledWith({
      errors: new Map(),
      lanes: [expect.objectContaining({ laneId: 'lane-1', score: laneScore('current') })],
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports missing final publications at the deadline and removes its listener', async () => {
    vi.useFakeTimers();
    const state = new DirectorMqttState(1000, vi.fn());
    state.setCompetition(competition());
    const result = state.waitForFreshFinalLaneSnapshots('competition-1', ['lane-1'], new Map(), 'current');
    await vi.advanceTimersByTimeAsync(1000);
    expect((await result).errors.get('lane-1')).toContain('did not publish its final competition state');
    state.updateCompetitionLane('competition-1', 'lane-1', {
      competitionState: laneState('current'),
      score: laneScore('current'),
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects retained lanes from different finish commands when retrying publication after restart', async () => {
    vi.useFakeTimers();
    const state = new DirectorMqttState(1000, vi.fn());
    const laneIds = ['lane-1', 'lane-2'];
    state.setCompetition({ ...competition(), phase: 'MATCH_COMPLETE', laneIds });
    for (const laneId of laneIds) {
      const command = `finish-${laneId}`;
      state.updateCompetitionLane('competition-1', laneId, {
        competitionState: { ...laneState(command), laneId },
        score: { ...laneScore(command), laneId },
      });
    }
    const result = state.waitForFreshFinalLaneSnapshots('competition-1', laneIds, new Map(), undefined);
    await vi.advanceTimersByTimeAsync(1000);
    const { errors, lanes } = await result;
    expect(errors.get('lane-2')).toContain('current finish command');
    expect(lanes).toEqual([]);
  });

  it('waits for the target series publication independently of command acknowledgements', async () => {
    vi.useFakeTimers();
    const state = new DirectorMqttState(1000, vi.fn());
    state.setCompetition(competition());
    const result = state.waitForTimedTargetLaneReadiness('competition-1', ['lane-1'], 1, 5);
    state.updateCompetitionLane('competition-1', 'lane-1', {
      competitionState: { ...laneState('current'), phase: 'MATCH', awaitingSeriesStart: true },
    });
    expect(vi.getTimerCount()).toBe(1);
    state.updateCompetitionLane('competition-1', 'lane-1', {
      competitionState: { ...laneState('current'), phase: 'MATCH', awaitingSeriesStart: false },
    });
    await expect(result).resolves.toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the first delivery in active history after the broker deduplication window rolls over', async () => {
    const changed = vi.fn();
    const state = new DirectorMqttState(1000, changed);
    state.setCompetition(competition());
    const first = {
      competitionId: 'competition-1',
      laneId: 'lane-1',
      sessionId: 'session-1',
      shotId: 'first',
      stageIndex: 1,
      seriesIndex: 0,
      shotNumberInSeries: 1,
      mode: 'MATCH' as const,
      scored: true,
      isRecorded: true,
      isReplay: false,
      x: 1,
      y: 1,
      rawScoreX10: 101,
      innerTen: false,
      timestamp: publishedAt,
      publishedAt,
    };
    const second = { ...first, shotId: 'second', shotNumberInSeries: 2 };
    state.observeCompetitionShot(first);
    for (let i = 0; i < 10_000; i++) state.rememberShot(`other-${i}`);
    state.observeCompetitionShot(second);
    changed.mockClear();
    state.observeCompetitionShot({ ...first, isReplay: true, publishedAt: '2026-09-09T00:10:00Z' });
    expect(state.getLane('lane-1')?.lastCompetitionShot).toEqual(second);
    expect(changed).not.toHaveBeenCalled();

    state.updateCompetitionLane('competition-1', 'lane-1', {
      competitionState: laneState('current'),
      score: laneScore('current'),
    });
    const result = () => state.waitForFreshFinalLaneSnapshots('competition-1', ['lane-1'], new Map(), 'current');
    expect((await result()).lanes[0]!.shots).toEqual([first, second]);
    state.clearCompetitionShotHistory('competition-1', 'lane-1');
    expect((await result()).lanes[0]!.shots).toEqual([]);
    expect(state.getLane('lane-1')?.lastCompetitionShot).toBeNull();
  });

  it('bounds shot deduplication and resets broker-scoped projections before replay', () => {
    const state = new DirectorMqttState(1000, vi.fn());
    expect(state.rememberShot('first')).toBe(true);
    expect(state.rememberShot('first')).toBe(false);
    for (let i = 0; i < 10_000; i++) state.rememberShot(`shot-${i}`);
    expect(state.rememberShot('first')).toBe(true);
    state.setCompetition(competition());
    state.updateCompetitionLane('competition-1', 'lane-1', { assignment: assignment('competition-1') });
    state.reset();
    expect(state.getLanes()).toEqual([]);
    expect(state.getCompetitions()).toEqual([]);
    expect(state.rememberShot('first')).toBe(true);
  });

  it('cancels pending snapshot waits and resets snapshot revisions on reset', async () => {
    vi.useFakeTimers();
    const state = new DirectorMqttState(10_000, vi.fn());
    state.setCompetition(competition());
    state.updateCompetitionLane('competition-1', 'lane-1', {
      competitionState: laneState('old'),
      score: laneScore('old'),
    });
    const baseline = state.captureCompetitionLaneSnapshotRevisions('competition-1', ['lane-1']);
    const finalWait = state.waitForFreshFinalLaneSnapshots('competition-1', ['lane-1'], baseline, 'current');
    const readyWait = state.waitForTimedTargetLaneReadiness('competition-1', ['lane-1'], 1, 5);
    expect(vi.getTimerCount()).toBe(2);

    state.reset();

    expect(vi.getTimerCount()).toBe(0);
    expect((await finalWait).errors.get('lane-1')).toContain('did not publish its final competition state');
    await expect(readyWait).resolves.toEqual(['lane-1']);

    state.updateCompetitionLane('competition-1', 'lane-1', { competitionState: laneState('next') });
    expect(state.captureCompetitionLaneSnapshotRevisions('competition-1', ['lane-1']).get('lane-1')).toEqual({
      competitionState: 1,
      score: 0,
    });
  });
});
