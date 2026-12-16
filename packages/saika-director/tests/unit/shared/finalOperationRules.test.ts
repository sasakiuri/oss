import { describe, expect, it } from 'vitest';

import {
  awaitingMainCheckpoint,
  finalStepSelectionIssue,
  finalStepSkippable,
  officialSelectionCount,
  shootOffUnitTotalX10,
} from '@/shared/finalOperationRules';

const timed = (participantSelection: string, requiredParticipantCount?: number) => ({
  kind: 'COMMAND',
  effect: { type: 'RUN_TIMED_TARGET', participantSelection, requiredParticipantCount },
});

describe('Final operation step rules', () => {
  it('skips only checks and announcements without a Lane effect', () => {
    expect(finalStepSkippable({ kind: 'CHECK', effect: { type: 'NONE' } })).toBe(true);
    expect(finalStepSkippable({ kind: 'ANNOUNCEMENT', effect: { type: 'NONE' } })).toBe(true);
    expect(finalStepSkippable({ kind: 'COMMAND', effect: { type: 'NONE' } })).toBe(false);
    expect(finalStepSkippable({ kind: 'CHECK', effect: { type: 'CHECKPOINT' } })).toBe(false);
  });

  it('requires the stated official selection and two tied Lanes', () => {
    expect(officialSelectionCount(timed('OFFICIAL_SELECTED', 2))).toBe(2);
    expect(officialSelectionCount(timed('ALL_ACTIVE', 2))).toBeUndefined();
    expect(finalStepSelectionIssue(timed('OFFICIAL_SELECTED', 2), 2)).toBeNull();
    expect(finalStepSelectionIssue(timed('OFFICIAL_SELECTED', 2), 1)).toBe('OFFICIAL_SELECTION_COUNT');
    expect(finalStepSelectionIssue(timed('OFFICIAL_SELECTED'), 0)).toBe('OFFICIAL_SELECTION_COUNT');
    expect(
      finalStepSelectionIssue(
        { kind: 'COMMAND', effect: { type: 'LOAD', participantSelection: 'OFFICIAL_SELECTED' } },
        1,
      ),
    ).toBe('OFFICIAL_SELECTION_COUNT');
    expect(finalStepSelectionIssue(timed('TIED_ONLY'), 1)).toBe('TIED_TOO_FEW');
    expect(finalStepSelectionIssue(timed('TIED_ONLY'), 2)).toBeNull();
    expect(finalStepSelectionIssue(timed('ALL_ACTIVE'), 0)).toBeNull();
  });

  it('starts a shoot-off only at a main-branch checkpoint awaiting confirmation and totals unit shots', () => {
    const checkpoint = { kind: 'CHECK', effect: { type: 'CHECKPOINT' } };
    expect(awaitingMainCheckpoint('MAIN', { status: 'AWAITING_CONFIRMATION', step: checkpoint })).toBe(true);
    expect(awaitingMainCheckpoint('SHOOT_OFF', { status: 'AWAITING_CONFIRMATION', step: checkpoint })).toBe(false);
    expect(awaitingMainCheckpoint('MAIN', { status: 'AWAITING_EXECUTION', step: checkpoint })).toBe(false);
    expect(awaitingMainCheckpoint('MAIN', null)).toBe(false);
    expect(
      shootOffUnitTotalX10({ laneIds: ['a', 'b'] }, [
        { laneId: 'a', scoreX10: 101 },
        { laneId: 'c', scoreX10: 99 },
        { laneId: 'b', scoreX10: 104 },
      ]),
    ).toBe(205);
  });
});
