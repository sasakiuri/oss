import { describe, expect, it } from 'vitest';

import { eventProjectionInputs, withCorrectedShots } from '@/main/modules/results/application/ResultScoreProjection';
import { ScoringDecision } from '@/main/modules/scoring-decisions/domain/ScoringDecision';

const evidence = (scoreX10: number, seriesIndex: number) => ({
  scoreX10,
  ranking: { shotId: null, ringScore: Math.floor(scoreX10 / 10), decimalScore: null, innerTen: null, seriesIndex },
});

describe('result score projection', () => {
  it('moves the total and each series by the difference the corrected shots make', () => {
    const corrected = [evidence(100, 0), evidence(95, 0), evidence(109, 1)];
    expect(
      withCorrectedShots(
        { totalScoreX10: 305, seriesScoresX10: [200, 105], shotsX10: [100, 100, 105], rankingShots: [] },
        [2, 1],
        corrected,
      ),
    ).toEqual({
      totalScoreX10: 304,
      seriesScoresX10: [195, 109],
      shotsX10: [100, 95, 109],
      rankingShots: corrected.map((shot) => shot.ranking),
    });
  });

  it('groups decisions by the caller key and finds a participant classification', () => {
    const decision = (participantId: string, relayNumber: number) =>
      ScoringDecision.create({
        eventId: 'event',
        participantId,
        relayNumber,
        resultScope: 'QUALIFICATION',
        resultIdAtDecision: `${participantId}-${relayNumber}`,
        sourceCompetitionId: null,
        type: 'WARNING',
        applicationPolicy: 'NONE',
        ruleReference: '6.12',
        publicRemark: 'Warning',
        officialName: 'Jury',
      });
    const first = decision('a', 1);
    const second = decision('a', 2);
    const classification = {
      participantId: 'b',
      classificationCode: 'DSQ' as const,
      decisionIds: ['sanction'],
      publicRemarks: ['DSQ'],
    };
    const inputs = eventProjectionInputs(
      [first, second],
      [classification],
      (item) => `${item.participantId}:${item.relayNumber}`,
    );
    expect(inputs.decisions('a:1')).toEqual([first]);
    expect(inputs.decisions('a:3')).toEqual([]);
    expect(inputs.classification('b')).toBe(classification);
    expect(inputs.classification('a')).toBeUndefined();
  });
});
