import { describe, expect, it } from 'vitest';

import { EventId, Participant, ParticipantId } from '@/main/modules/championship';
import { QualificationResultsReader } from '@/main/modules/results/application/QualificationResultsReader';
import { applyQualificationScoreOverlays } from '@/main/modules/results/application/QualificationScoreOverlaySource';
import { qualificationCorrectionBasis } from '@/main/modules/results/application/ResultScoreCorrectionSource';
import { qualificationSeriesLayout } from '@/main/modules/results/domain/FiledSeriesLayout';
import { ScoringDecisionTargetResolver } from '@/main/modules/results/application/ScoringDecisionTargetResolver';
import type { IFinalResultRepository } from '@/main/modules/results/domain/IFinalResultRepository';
import type { IResultRepository } from '@/main/modules/results/domain/IResultRepository';
import { Result } from '@/main/modules/results/domain/Result';
import { ResultId } from '@/main/modules/results/domain/ResultId';
import type { IScoringDecisionRepository } from '@/main/modules/scoring-decisions';
import { ScoringDecision } from '@/main/modules/scoring-decisions/domain/ScoringDecision';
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

/** A filed row with the given number of 10.0 shots split over the given number of series totals. */
function row(shotCount: number, seriesCount: number): Result {
  const shots = Array<number>(shotCount).fill(10);
  const series = Array.from({ length: seriesCount }, (_, index) =>
    Math.min(
      10 * Math.ceil(shotCount / seriesCount),
      10 * Math.max(0, shotCount - index * Math.ceil(shotCount / seriesCount)),
    ),
  );
  return Result.reconstruct({
    id: ResultId.create(RESULT_ID),
    eventId: EventId.create(EVENT_ID),
    participantId: ParticipantId.create(PARTICIPANT_ID),
    playerName: 'Athlete',
    affiliation: 'Team',
    totalScore: shotCount * 10,
    seriesScores: series,
    shots,
    relayNumber: 1,
    confirmedAt: new Date('2026-09-01T00:00:00.000Z'),
    status: 'confirmed',
    sourceCompetitionId: 'competition-1',
  });
}

function resolveTarget(result: Result) {
  return new ScoringDecisionTargetResolver(
    eventsOf(BR60S),
    { findById: () => result } as unknown as IResultRepository,
    {} as IFinalResultRepository,
  ).resolve(RESULT_ID, 'QUALIFICATION');
}

const noOverlays = { revision: '', active: [] };

describe('filed Qualification series layout as each reader sees it', () => {
  it.each([
    ['an even row', 60, 6, [10, 10, 10, 10, 10, 10]],
    ['a row of uneven size', 25, 3, [9, 9, 7]],
    ['a row whose last series is empty', 9, 4, [3, 3, 3]],
    ['a row without shots or series', 0, 0, []],
  ])('resolves the decision target of %s', async (_case, shots, series, seriesShotCounts) => {
    expect(await resolveTarget(row(shots, series))).toMatchObject({ filedSeriesCount: series, seriesShotCounts });
  });

  it('refuses a decision target with shots but no series', async () => {
    await expect(resolveTarget(row(5, 0))).rejects.toThrow('Qualification result has shots without series');
  });

  it('bases a correction on even series and refuses a row that does not divide', () => {
    const even = qualificationCorrectionBasis(row(60, 6), noOverlays, qualificationSeriesLayout(row(60, 6), BR60S));
    expect(even.seriesShotCounts).toEqual([10, 10, 10, 10, 10, 10]);
    expect(even.issues).toEqual([]);
    expect(even.shots.map((shot) => shot.ranking.seriesIndex)).toEqual(
      Array.from({ length: 60 }, (_, index) => Math.floor(index / 10)),
    );

    const uneven = qualificationCorrectionBasis(row(25, 3), noOverlays, qualificationSeriesLayout(row(25, 3), BR60S));
    expect(uneven.seriesShotCounts).toEqual([25 / 3, 25 / 3, 25 / 3]);
    expect(uneven.issues).toEqual(['Reconcile the source series layout']);
    expect(uneven.shots.map((shot) => shot.ranking.seriesIndex)).toEqual(
      Array.from({ length: 25 }, (_, index) => Math.floor(index / (25 / 3))),
    );
  });

  it('replaces an even series and holds every replacement on a row that does not divide', () => {
    const replacement = (result: Result, shotsX10: number[]) => ({
      revision: 'overlay-1',
      active: [
        {
          id: 'overlay-1',
          sourceDigest: applyQualificationScoreOverlays(result, noOverlays, qualificationSeriesLayout(result, BR60S))
            .sourceDigest,
          seriesIndex: 1,
          shotsX10,
          rankingShots: shotsX10.map((scoreX10) => ({
            shotId: null,
            ringScore: Math.floor(scoreX10 / 10),
            decimalScore: scoreX10 / 10,
            innerTen: null,
            seriesIndex: 1,
          })),
          publicRemark: 'Replacement series',
          issues: [],
        },
      ],
    });
    const even = row(60, 6);
    const applied = applyQualificationScoreOverlays(
      even,
      replacement(even, Array<number>(10).fill(95)),
      qualificationSeriesLayout(even, BR60S),
    );
    expect(applied.issues).toEqual([]);
    expect(applied.seriesScoresX10).toEqual([1000, 950, 1000, 1000, 1000, 1000]);
    expect(applied.shotsX10.slice(10, 20)).toEqual(Array<number>(10).fill(95));
    expect(applied.rankingShots.map((shot) => shot.seriesIndex)).toEqual(
      Array.from({ length: 60 }, (_, index) => Math.floor(index / 10)),
    );
    expect(applied.rankingShots.slice(10, 20).map((shot) => shot.decimalScore)).toEqual(Array<number>(10).fill(9.5));

    const uneven = row(25, 3);
    const held = applyQualificationScoreOverlays(
      uneven,
      replacement(uneven, Array<number>(9).fill(95)),
      qualificationSeriesLayout(uneven, BR60S),
    );
    expect(held.issues).toEqual(['Score application overlay-1 requires reconciliation']);
    expect(held.seriesScoresX10).toEqual([900, 900, 700]);
  });

  it('reads the series of a row that does not divide in rounded-up series', async () => {
    const result = row(25, 3);
    const decision = (seriesIndex: number, shotIndex: number) =>
      ScoringDecision.create({
        eventId: EVENT_ID,
        participantId: PARTICIPANT_ID,
        relayNumber: 1,
        resultScope: 'QUALIFICATION',
        resultIdAtDecision: RESULT_ID,
        sourceCompetitionId: 'competition-1',
        type: 'MARK_MISS',
        applicationPolicy: 'SPECIFIC_SHOT',
        seriesIndex,
        shotIndex,
        ruleReference: '6.12.6.2 a',
        publicRemark: 'Miss recorded',
        officialName: 'Jury A',
      });
    const history = [decision(0, 8), decision(1, 9), decision(1, 8)];
    const registry = new CompetitionTypeRegistry();
    registry.registerStrategy(new IssfStandardStrategy());
    registry.register(BR60S);
    const reader = new QualificationResultsReader(
      eventsOf(BR60S),
      { findByEventId: () => [result], findByEventIdAndRelay: () => [result] } as unknown as IResultRepository,
      { findByEventId: () => history } as unknown as IScoringDecisionRepository,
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
    expect(projected).toMatchObject({ seriesScores: [80, 80, 70], totalScore: 230 });
    expect(projected!.projectionIssues).toContain(`Decision ${history[2]!.id} targets an unavailable shot`);
  });
});
