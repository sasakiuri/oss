import { describe, expect, it } from 'vitest';

import {
  finalControlDecisionState,
  isEffectiveElimination,
} from '@/main/modules/final-control/domain/FinalControlDecisionState';
import type { FinalControlEntryInput } from '@/main/modules/final-control';
import { mixedTeamFinalDecisionState } from '@/main/modules/mixed-team-final-control/domain/MixedTeamFinalDecisionState';
import type { MixedTeamFinalEntryInput } from '@/main/modules/mixed-team-final-control';

const DECISION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LANE_A = '11111111-1111-4111-8111-111111111111';
const LANE_B = '22222222-2222-4222-8222-222222222222';

function result(id: string, status: 'DONE' | 'ERROR' | 'TIMEOUT'): FinalControlEntryInput {
  return {
    id,
    decisionId: DECISION_ID,
    entryType: 'COMMAND_RESULT',
    commandId: id,
    commandStatus: status,
    statement: status,
    officialName: 'CRO',
    recordedAt: '2026-09-01T00:00:00.000Z',
  };
}

const voidEntry = {
  id: 'void',
  decisionId: DECISION_ID,
  entryType: 'VOID' as const,
  statement: 'Wrong Lane',
  officialName: 'Jury',
  recordedAt: '2026-09-01T00:00:00.000Z',
};

describe('Final checkpoint decision state', () => {
  it('completes an individual decision with the first DONE result and keeps every attempt', () => {
    const state = finalControlDecisionState([result('a', 'TIMEOUT'), result('b', 'DONE'), result('c', 'ERROR')]);

    expect(state).toMatchObject({ voided: false, commandCompleted: true });
    expect(state.commandAttempts.map((attempt) => [attempt.commandId, attempt.status])).toEqual([
      ['a', 'TIMEOUT'],
      ['b', 'DONE'],
      ['c', 'ERROR'],
    ]);
    expect(isEffectiveElimination(state)).toBe(true);
  });

  it('counts a voided or incomplete decision as no elimination', () => {
    const voided = finalControlDecisionState([
      result('a', 'DONE'),
      { ...voidEntry, commandId: null, commandStatus: null },
    ]);

    expect(voided).toMatchObject({ voided: true, commandCompleted: true });
    expect(isEffectiveElimination(voided)).toBe(false);
    expect(isEffectiveElimination(finalControlDecisionState([result('a', 'TIMEOUT')]))).toBe(false);
  });

  it('completes a Mixed Team decision when the latest result of every member is DONE', () => {
    const batch = (id: string, laneResults: [string, 'DONE' | 'ERROR' | 'TIMEOUT'][]): MixedTeamFinalEntryInput => ({
      id,
      decisionId: DECISION_ID,
      entryType: 'COMMAND_BATCH',
      commandResults: laneResults.map(([laneId, status]) => ({ laneId, commandId: id, status, error: null })),
      statement: id,
      officialName: 'CRO',
      recordedAt: '2026-09-01T00:00:00.000Z',
    });
    const members = [LANE_A, LANE_B];

    expect(
      mixedTeamFinalDecisionState(members, [
        batch('a', [
          [LANE_A, 'DONE'],
          [LANE_B, 'TIMEOUT'],
        ]),
      ]),
    ).toMatchObject({
      commandCompleted: false,
      latestLaneStatuses: { [LANE_A]: 'DONE', [LANE_B]: 'TIMEOUT' },
    });
    const completed = mixedTeamFinalDecisionState(members, [
      batch('a', [
        [LANE_A, 'DONE'],
        [LANE_B, 'TIMEOUT'],
      ]),
      batch('b', [[LANE_B, 'DONE']]),
    ]);
    expect(completed).toMatchObject({ voided: false, commandCompleted: true });
    expect(completed.commandAttempts).toHaveLength(2);
    expect(
      mixedTeamFinalDecisionState(members, [
        batch('a', [
          [LANE_A, 'DONE'],
          [LANE_B, 'DONE'],
        ]),
        { ...voidEntry, commandResults: null },
      ]),
    ).toMatchObject({ voided: true, commandCompleted: true });
  });
});
