// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { runControlState } from '@/renderer/presentation/features/competition-control/runControlRules';

type Selection = Parameters<typeof runControlState>[0];
type Phase = NonNullable<Selection['activeCompetition']>['phase'];

function selection(phase: Phase): Selection {
  return {
    activeCompetition: { phase, laneIds: ['A', 'B'] },
    pendingJoinLaneIds: [],
    pendingSightingLaneIds: [],
    selectedJoinLaneIds: ['C'],
    selectedJoinedLaneIds: ['A', 'B'],
    selectedLeaveLaneIds: [],
    advanceSeriesSource: null,
  };
}

const ready = { baseControlsDisabled: false, setupPending: false };

describe('competition run controls', () => {
  it('keeps setup editable while a pending join or relay setup blocks sighting', () => {
    const setup = selection('NOT_STARTED');
    expect(runControlState(setup, ready)).toMatchObject({ canJoin: true, canStartSighting: true });
    expect(runControlState({ ...setup, pendingJoinLaneIds: ['B'] }, ready)).toMatchObject({
      canJoin: true,
      canStartSighting: false,
    });
    expect(runControlState(setup, { ...ready, setupPending: true }).canStartSighting).toBe(false);
    expect(runControlState({ ...setup, selectedJoinLaneIds: [] }, ready).canJoin).toBe(false);
    const empty = { phase: 'NOT_STARTED' as const, laneIds: [] };
    expect(runControlState({ ...setup, activeCompetition: empty }, ready).canStartSighting).toBe(false);
  });

  it('requires the whole selected membership to be removable', () => {
    const sighting = { ...selection('SIGHTING'), pendingSightingLaneIds: ['A'] };
    expect(runControlState({ ...sighting, selectedLeaveLaneIds: ['A'] }, ready).canLeave).toBe(false);
    expect(runControlState({ ...sighting, selectedJoinedLaneIds: [] }, ready).canLeave).toBe(false);
    const removable = { ...sighting, selectedJoinedLaneIds: ['A'], selectedLeaveLaneIds: ['A'] };
    expect(runControlState(removable, ready)).toMatchObject({ canLeave: true, canJoin: false });
  });

  it('keeps the retry label when disabled and allows ending only after every Lane starts sighting', () => {
    const sighting = selection('SIGHTING');
    const retry = { ...sighting, pendingSightingLaneIds: ['B'] };
    expect(runControlState(retry, ready)).toMatchObject({
      canStartSighting: true,
      retrySighting: true,
      canEndSighting: false,
    });
    expect(runControlState(retry, { ...ready, baseControlsDisabled: true })).toMatchObject({
      canStartSighting: false,
      retrySighting: true,
    });
    expect(runControlState(sighting, ready)).toMatchObject({
      canStartSighting: false,
      retrySighting: false,
      canEndSighting: true,
      canStartMatch: false,
    });
  });

  it('requires both match phase and a series source to advance', () => {
    const advanceSeriesSource = { stageIndex: 0, fromSeriesIndex: 1 };
    expect(runControlState({ ...selection('SIGHTING_COMPLETE'), advanceSeriesSource }, ready)).toMatchObject({
      canStartMatch: true,
      canAdvanceSeries: false,
    });
    const match = selection('MATCH');
    expect(runControlState(match, ready).canAdvanceSeries).toBe(false);
    expect(runControlState({ ...match, advanceSeriesSource }, ready)).toMatchObject({
      canStartMatch: false,
      canAdvanceSeries: true,
    });
  });

  it('keeps only cleanup available at completion and respects the global lock', () => {
    const complete = { ...selection('MATCH_COMPLETE'), selectedLeaveLaneIds: ['A', 'B'] };
    expect(runControlState(complete, ready)).toEqual({
      canJoin: false,
      canLeave: false,
      canStartSighting: false,
      retrySighting: false,
      canEndSighting: false,
      canStartMatch: false,
      canAdvanceSeries: false,
      canFinish: true,
      retryCleanup: true,
    });
    expect(runControlState(complete, { ...ready, baseControlsDisabled: true }).canFinish).toBe(false);
    expect(runControlState({ ...complete, activeCompetition: null }, ready).canFinish).toBe(false);
  });
});
