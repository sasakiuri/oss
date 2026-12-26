import { describe, expect, it, vi } from 'vitest';

import { EventId, ParticipantId } from '@/main/modules/championship';
import { FinalPlacementReviewEntry } from '@/main/modules/final-placement-review/domain/FinalPlacementReviewEntry';
import type { IResultScoreCorrectionSource, ResultClassificationOverlay } from '@/main/modules/results';
import { FinalResultsReader } from '@/main/modules/results/application/FinalResultsReader';
import { FinalResult } from '@/main/modules/results/domain/FinalResult';
import { FinalResultId } from '@/main/modules/results/domain/FinalResultId';
import { ScoringDecision } from '@/main/modules/scoring-decisions/domain/ScoringDecision';
import { BR60S_FINAL } from '@/shared/competitionTypes/definitions/BR60S_FINAL';
import { eventsOf } from '../../../../../helpers/eventDefinitions';
import { noResultClassificationOverlays, noResultScoreCorrections } from '../../../../../helpers/resultCollaborators';

describe('FinalResultsReader', () => {
  it('projects Final decisions over variable series without silently changing source placement', async () => {
    const eventId = '11111111-1111-4111-8111-111111111111';
    const participantId = '22222222-2222-4222-8222-222222222222';
    const result = FinalResult.reconstruct({
      id: FinalResultId.create('33333333-3333-4333-8333-333333333333'),
      eventId: EventId.create(eventId),
      participantId: ParticipantId.create(participantId),
      playerName: 'Final Athlete',
      affiliation: 'Team',
      firingPointNumber: 1,
      stage1Shots: Array.from({ length: 10 }, () => 10),
      stage1Total: 100,
      stage2Shots: Array.from({ length: 14 }, () => 10),
      stage2Total: 140,
      totalScore: 240,
      finalRank: 1,
      remarks: 'SO',
      status: 'finished',
    });
    const history = [
      ScoringDecision.create({
        eventId,
        participantId,
        relayNumber: 1,
        resultScope: 'FINAL',
        resultIdAtDecision: result.id.value,
        sourceCompetitionId: null,
        type: 'DEDUCTION',
        applicationPolicy: 'LOWEST_SHOT_IN_SERIES',
        pointsX10: 10,
        seriesIndex: 2,
        ruleReference: '6.17',
        publicRemark: 'One-point deduction',
        officialName: 'Final Jury',
      }),
    ];
    const results = {
      findByEventId: vi.fn(() => [result]),
    };
    const decisions = {
      findByEventId: vi.fn(() => [...history]),
    };
    const reviews: FinalPlacementReviewEntry[] = [];
    const placementReviews = {
      findByEventId: vi.fn(() => [...reviews]),
    };
    const overlays: ResultClassificationOverlay[] = [];
    let correction: IResultScoreCorrectionSource['project'] = (basis) => ({
      shots: basis.shots,
      shotOrigins: basis.shots.map((_, sourceShotIndex) => ({ sourceShotIndex, corrected: false })),
      revision: '',
      ids: [],
      remarks: [],
      issues: [],
    });
    const reader = new FinalResultsReader(
      eventsOf(BR60S_FINAL),
      results,
      decisions,
      placementReviews,
      {
        findByEventId: () => [...overlays],
      },
      { project: (basis) => correction(basis) },
    );

    const snapshot = await reader.getSnapshot(eventId);
    const projected = snapshot.results[0]!;

    expect(projected).toMatchObject({
      participantId,
      sourceRank: 1,
      rank: 1,
      seriesShotCounts: [5, 5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      seriesScores: [50, 50, 9, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10],
      baseTotalScore: 240,
      stage1Total: 100,
      stage2Total: 139,
      totalScore: 239,
      scoreAdjustment: 1,
      deductionTotal: 1,
      decisionCount: 1,
      placementReviewRequired: true,
      placementReviewId: null,
      remarks: 'SO; One-point deduction',
    });
    expect(projected.projectionIssues).toContain(
      'Final placement must be reviewed after a score or classification intervention',
    );
    expect(result.totalScore).toBe(240);
    expect(result.finalRank).toBe(1);
    expect(snapshot.scoringRevision).toMatch(/^[a-f0-9]{64}$/);
    expect(projected.scoringRevision).toMatch(/^[a-f0-9]{64}$/);

    const review = FinalPlacementReviewEntry.createReview({
      eventId,
      scoringRevision: snapshot.scoringRevision,
      placements: [{ resultId: result.id.value, participantId, rank: 2 }],
      ruleReference: '6.17',
      statement: 'Elimination and shoot-off history reviewed',
      officialName: 'Final Jury Chair',
    });
    reviews.push(review);
    const reviewed = (await reader.getByEvent(eventId))[0]!;
    expect(reviewed).toMatchObject({
      sourceRank: 1,
      rank: 2,
      placementReviewId: review.id,
      placementReviewRequired: false,
    });
    expect(reviewed.projectionIssues).not.toContain(
      'Final placement must be reviewed after a score or classification intervention',
    );

    history.push(
      ScoringDecision.create({
        eventId,
        participantId,
        relayNumber: 1,
        resultScope: 'FINAL',
        resultIdAtDecision: result.id.value,
        sourceCompetitionId: null,
        type: 'ANNUL_SHOT',
        applicationPolicy: 'SPECIFIC_SHOT',
        seriesIndex: 2,
        shotIndex: 10,
        ruleReference: '6.17',
        publicRemark: 'Shot 11 annulled',
        officialName: 'Final Jury',
      }),
    );
    const stale = (await reader.getByEvent(eventId))[0]!;
    expect(stale).toMatchObject({ rank: 1, placementReviewId: null, placementReviewRequired: true });
    expect(stale.scoringRevision).not.toBe(projected.scoringRevision);

    overlays.push({
      participantId,
      classificationCode: 'DQB',
      decisionIds: ['championship-sanction-1'],
      publicRemarks: ['DQB — championship sanction'],
    });
    const classified = (await reader.getByEvent(eventId))[0]!;
    expect(classified).toMatchObject({ rank: 0, totalScore: 0, classificationCode: 'DQB', decisionCount: 3 });
    expect(classified.remarks).toContain('DQB — championship sanction');
    expect(classified.scoringRevision).not.toBe(stale.scoringRevision);

    overlays.length = 0;
    history.splice(1); // Keep the independent one-point scoring decision.
    const issues: string[] = [];
    correction = (basis) => ({
      shotOrigins: basis.shots.map((_, sourceShotIndex) => ({ sourceShotIndex, corrected: sourceShotIndex === 0 })),
      shots: basis.shots.map((shot, index) => (index === 0 ? { ...shot, scoreX10: 109 } : shot)),
      revision: 'correction-v1',
      ids: ['restoration'],
      remarks: ['Jury score correction applied'],
      issues,
    });
    const correctedSnapshot = await reader.getSnapshot(eventId);
    expect(correctedSnapshot.results[0]).toMatchObject({
      totalScore: 239.9,
      scoreAdjustment: 0.1,
      baseTotalScore: 240,
      deductionTotal: 1,
      stage1Total: 100.9,
      stage2Total: 139,
      decisionCount: 2,
      placementReviewRequired: true,
    });
    reviews.push(
      FinalPlacementReviewEntry.createReview({
        eventId,
        scoringRevision: correctedSnapshot.scoringRevision,
        placements: [{ resultId: result.id.value, participantId, rank: 2 }],
        ruleReference: '6.17',
        statement: 'Corrected evidence reviewed',
        officialName: 'Jury',
      }),
    );
    expect((await reader.getByEvent(eventId))[0]!.placementReviewRequired).toBe(false);
    issues.push('Jury evidence changed');
    const correctionStale = await reader.getSnapshot(eventId);
    expect(correctionStale.scoringRevision).not.toBe(correctedSnapshot.scoringRevision);
    expect(correctionStale.results[0]).toMatchObject({ placementReviewRequired: true, placementReviewId: null });
    expect(correctionStale.results[0]!.projectionIssues).toContain('Jury evidence changed');
    expect(result.totalScore).toBe(240);
  });

  it('supports an incomplete current Final series and non-scoring remarks without placement review', async () => {
    const eventId = '44444444-4444-4444-8444-444444444444';
    const participantId = '55555555-5555-4555-8555-555555555555';
    const result = FinalResult.reconstruct({
      id: FinalResultId.create('66666666-6666-4666-8666-666666666666'),
      eventId: EventId.create(eventId),
      participantId: ParticipantId.create(participantId),
      playerName: 'Partial Athlete',
      affiliation: 'Team',
      firingPointNumber: 2,
      stage1Shots: [10, 10, 10, 10, 10, 10],
      stage1Total: 60,
      stage2Shots: [],
      stage2Total: 0,
      totalScore: 60,
      finalRank: 2,
      remarks: '',
      status: 'in_progress',
    });
    const history = [
      ScoringDecision.create({
        eventId,
        participantId,
        relayNumber: 1,
        resultScope: 'FINAL',
        resultIdAtDecision: result.id.value,
        sourceCompetitionId: null,
        type: 'REMARK',
        applicationPolicy: 'NONE',
        ruleReference: '6.14.6',
        publicRemark: 'Timing reviewed',
        officialName: 'Final Jury',
      }),
    ];
    const results = { findByEventId: vi.fn(() => [result]) };
    const decisions = {
      findByEventId: vi.fn(() => history),
    };
    const placementReviews = {
      findByEventId: vi.fn(() => []),
    };

    const projected = (
      await new FinalResultsReader(
        eventsOf(BR60S_FINAL),
        results,
        decisions,
        placementReviews,
        noResultClassificationOverlays,
        noResultScoreCorrections,
      ).getByEvent(eventId)
    )[0]!;

    expect(projected.seriesShotCounts).toEqual([5, 1]);
    expect(projected.seriesScores).toEqual([50, 10]);
    expect(projected.placementReviewRequired).toBe(false);
    expect(projected.projectionIssues).toEqual([]);
    expect(projected.remarks).toBe('Timing reviewed');
  });

  it.each([50.95, Number.POSITIVE_INFINITY])(
    'keeps unamended display shots and zero adjustment on a held Final total of %s',
    (totalScore) => {
      const eventId = '77777777-7777-4777-8777-777777777777';
      const participantId = '88888888-8888-4888-8888-888888888888';
      const result = FinalResult.reconstruct({
        id: FinalResultId.create('99999999-9999-4999-8999-999999999999'),
        eventId: EventId.create(eventId),
        participantId: ParticipantId.create(participantId),
        playerName: 'Held Finalist',
        affiliation: 'Team',
        firingPointNumber: 3,
        stage1Shots: [10.95, 10, 10, 10, 10],
        stage1Total: 50.95,
        stage2Shots: [],
        stage2Total: 0,
        totalScore,
        finalRank: 1,
        remarks: '',
        status: 'finished',
      });
      const reader = new FinalResultsReader(
        eventsOf(BR60S_FINAL),
        { findByEventId: vi.fn(() => [result]) },
        { findByEventId: vi.fn(() => []) },
        { findByEventId: vi.fn(() => []) },
        noResultClassificationOverlays,
        {
          project: (basis) => ({
            shotOrigins: basis.shots.map((_, index) => ({
              sourceShotIndex: index === 0 ? null : index,
              corrected: index === 0,
            })),
            shots: basis.shots.map((shot, index) =>
              index === 0 ? { scoreX10: 109, ranking: { ...shot.ranking, shotId: 'corrected-shot' } } : shot,
            ),
            revision: 'correction-v1',
            ids: ['restoration'],
            remarks: ['Jury score correction applied'],
            issues: [],
          }),
        },
      );

      const { snapshot, display } = reader.projectSnapshot(eventId);
      expect(snapshot.results[0]!.totalScore).toBe(totalScore);
      expect(snapshot.results[0]!.scoreAdjustment).toBe(0);
      expect(snapshot.results[0]!.stage1Shots[0]).toBe(10.95);
      expect(display[0]!.shots[0]).toEqual({
        score: 10.95,
        sourceShotId: null,
        sourceShotIndex: 0,
        corrected: false,
      });
    },
  );
});
