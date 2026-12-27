// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { resolveShootOffRound } from '@/main/modules/final-operations/domain/resolveShootOffRound';
import type { FinalOperationShootOffShot } from '@/main/modules/final-operations/domain/IFinalOperationRepository';

function shot(laneId: string, scoreX10: number, sourceScoreX10 = scoreX10): FinalOperationShootOffShot {
  return {
    id: 'observation-' + laneId,
    runId: 'run',
    iteration: 1,
    laneId,
    shotId: 'shot-' + laneId,
    scoreX10,
    sourceScoreX10,
    x: null,
    y: null,
    firedAt: '2026-09-02T03:10:00.000Z',
    observedAt: '2026-09-02T03:10:01.000Z',
  };
}

describe('shoot-off round resolution', () => {
  const units = [
    { unitId: 'blue', label: 'Blue', laneIds: ['f', 'e'] },
    { unitId: 'red', label: 'Red', laneIds: ['a', 'b'] },
    { unitId: 'green', label: 'Green', laneIds: ['c', 'd'] },
  ];
  const eligibleLaneIds = ['a', 'b', 'c', 'd', 'e', 'f'];

  it('carries only tied lowest teams in scoring-unit order and keeps the source scores in observation order', () => {
    const shots = [shot('a', 10), shot('b', 10), shot('c', 0, 83), shot('d', 10), shot('e', 10), shot('f', 0, 81)];
    const outcome = resolveShootOffRound({ eligibleLaneIds, units, shotsPerLane: 1, shots });

    expect(outcome).toMatchObject({
      minimumScoreX10: 10,
      eliminatedUnitId: null,
      eliminatedLaneId: null,
      eliminatedLaneIds: [],
      remainingTiedUnitIds: ['blue', 'green'],
      remainingTiedLaneIds: ['f', 'e', 'c', 'd'],
    });
    expect(outcome.shots?.map((entry) => entry.sourceScoreX10)).toEqual([10, 10, 83, 10, 10, 81]);
    expect(outcome.unitScores.map((unit) => unit.scoreX10)).toEqual([10, 20, 10]);
  });

  it('reports every missing Lane in eligibility order, including a Lane with only some of its shots', () => {
    const shots = eligibleLaneIds
      .filter((lane) => lane !== 'b')
      .flatMap((lane) => [
        shot(lane, 98),
        ...(lane === 'e' ? [] : [{ ...shot(lane, 97), id: 'second-' + lane, shotId: 'second-' + lane }]),
      ]);
    expect(() => resolveShootOffRound({ eligibleLaneIds, units, shotsPerLane: 2, shots })).toThrow(
      'Shoot-off requires 2 shot(s) per Lane; incomplete Lane(s): b, e',
    );
  });
});
