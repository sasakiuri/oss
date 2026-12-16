import { describe, expect, it } from 'vitest';

import { EventId, Participant, ParticipantId } from '@/main/modules/championship';
import { QualificationResultsReader } from '@/main/modules/results/application/QualificationResultsReader';
import { ScoringDecisionTargetResolver } from '@/main/modules/results/application/ScoringDecisionTargetResolver';
import type { IFinalResultRepository } from '@/main/modules/results/domain/IFinalResultRepository';
import type { IResultRepository } from '@/main/modules/results/domain/IResultRepository';
import { layoutQualificationScoreSeries } from '@/main/modules/results/domain/QualificationScoreLayout';
import { Result } from '@/main/modules/results/domain/Result';
import { ResultId } from '@/main/modules/results/domain/ResultId';
import type { IScoringDecisionRepository } from '@/main/modules/scoring-decisions';
import { ScoringDecision } from '@/main/modules/scoring-decisions/domain/ScoringDecision';
import type { CompetitionTypeDefinition } from '@/shared/competitionTypes';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes/CompetitionTypeRegistry';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { IssfStandardStrategy } from '@/shared/competitionTypes/strategies/IssfStandardStrategy';
import { eventsOf } from '../../../../../helpers/eventDefinitions';
import {
  noQualificationScoreOverlays,
  noResultClassificationOverlays,
  noResultScoreCorrections,
} from '../../../../../helpers/resultCollaborators';

const RESULT_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const PARTICIPANT_ID = '33333333-3333-4333-8333-333333333333';

/** A Qualification whose match series hold 20, 20, 10 and 10 shots; the filing accepts such a layout. */
const UNEVEN: CompetitionTypeDefinition = {
  ...BR60S,
  id: 'UNEVEN60',
  config: {
    ...BR60S.config,
    stages: [
      BR60S.config.stages[0]!,
      { ...BR60S.config.stages[1]!, series: [{ shots: 20 }, { shots: 20 }, { shots: 10 }, { shots: 10 }] },
    ],
  },
  resultFormat: { ...BR60S.resultFormat, totalSeries: 4 },
};

/** The row the filing writes for 60 shots of 10.0 in the declared series. */
function filed(): Result {
  const series = layoutQualificationScoreSeries(
    UNEVEN,
    [20, 20, 10, 10].map((shots, seriesIndex) => ({
      stageIndex: 1,
      seriesIndex,
      scoresX10: Array<number>(shots).fill(100),
      totalX10: shots * 100,
    })),
  );
  return Result.reconstruct({
    id: ResultId.create(RESULT_ID),
    eventId: EventId.create(EVENT_ID),
    participantId: ParticipantId.create(PARTICIPANT_ID),
    playerName: 'Athlete',
    affiliation: 'Team',
    totalScore: 600,
    seriesScores: series.map((entry) => entry.totalX10 / 10),
    shots: series.flatMap((entry) => entry.scoresX10.map((score) => score / 10)),
    relayNumber: 1,
    confirmedAt: new Date('2026-09-01T00:00:00.000Z'),
    status: 'confirmed',
    sourceCompetitionId: 'competition-1',
  });
}

describe('a Qualification result filed in uneven series', () => {
  it('is addressed by decisions in the series it was filed in', async () => {
    const result = filed();
    const target = await new ScoringDecisionTargetResolver(
      eventsOf(UNEVEN),
      { findById: () => result } as unknown as IResultRepository,
      {} as IFinalResultRepository,
    ).resolve(RESULT_ID, 'QUALIFICATION');
    expect(target).toMatchObject({ filedSeriesCount: 4, seriesShotCounts: [20, 20, 10, 10] });
  });

  it('applies a decision to a shot of its filed series', () => {
    const result = filed();
    // Shot 45 belongs to the third filed series (shots 40 to 49).
    const decision = ScoringDecision.create({
      eventId: EVENT_ID,
      participantId: PARTICIPANT_ID,
      relayNumber: 1,
      resultScope: 'QUALIFICATION',
      resultIdAtDecision: RESULT_ID,
      sourceCompetitionId: 'competition-1',
      type: 'MARK_MISS',
      applicationPolicy: 'SPECIFIC_SHOT',
      seriesIndex: 2,
      shotIndex: 45,
      ruleReference: '6.12.6.2 a',
      publicRemark: 'Miss recorded',
      officialName: 'Jury A',
    });
    const registry = new CompetitionTypeRegistry();
    registry.registerStrategy(new IssfStandardStrategy());
    registry.register(UNEVEN);
    const reader = new QualificationResultsReader(
      eventsOf(UNEVEN),
      { findByEventId: () => [result], findByEventIdAndRelay: () => [result] } as unknown as IResultRepository,
      { findByEventId: () => [decision] } as unknown as IScoringDecisionRepository,
      registry,
      {
        findByEventId: () => [
          Participant.create(result.participantId, result.eventId, 'Athlete', 'Team', null, 0, 'Athlete', {
            teamId: 'club',
            teamName: 'Club',
            nationCode: 'JPN',
            gender: 'F',
          }),
        ],
      },
      noResultClassificationOverlays,
      noQualificationScoreOverlays,
      noResultScoreCorrections,
    );

    const [projected] = reader.getByEvent(EVENT_ID);
    expect(projected!.projectionIssues).toEqual([]);
    expect(projected).toMatchObject({ seriesScores: [200, 200, 90, 100], totalScore: 590 });
  });
});
