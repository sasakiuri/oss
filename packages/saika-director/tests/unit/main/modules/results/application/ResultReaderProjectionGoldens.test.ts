import { describe, expect, it } from 'vitest';

import { sha256Json } from '@/main/domain/sha256Json';
import { EventId, Participant, ParticipantId } from '@/main/modules/championship';
import type { IFinalPlacementReviewRepository } from '@/main/modules/final-placement-review';
import type {
  IResultScoreCorrectionSource,
  QualificationScoreOverlayHistory,
  ResultClassificationOverlay,
  ScoreCorrectionBasis,
  ScoreCorrectionProjection,
} from '@/main/modules/results';
import { qualificationScoreSourceDigest } from '@/main/modules/results';
import { FinalResultsReader } from '@/main/modules/results/application/FinalResultsReader';
import { QualificationResultsReader } from '@/main/modules/results/application/QualificationResultsReader';
import { FinalResult, type FinalResultStatus } from '@/main/modules/results/domain/FinalResult';
import { FinalResultId } from '@/main/modules/results/domain/FinalResultId';
import type { IFinalResultRepository } from '@/main/modules/results/domain/IFinalResultRepository';
import type { IResultRepository } from '@/main/modules/results/domain/IResultRepository';
import { Result } from '@/main/modules/results/domain/Result';
import { ResultId } from '@/main/modules/results/domain/ResultId';
import type { IScoringDecisionRepository } from '@/main/modules/scoring-decisions';
import { ScoringDecision } from '@/main/modules/scoring-decisions/domain/ScoringDecision';
import type { RankingShotEvidence } from '@/shared/competitionTypes';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes/CompetitionTypeRegistry';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { BR60S_FINAL } from '@/shared/competitionTypes/definitions/BR60S_FINAL';
import { IssfStandardStrategy } from '@/shared/competitionTypes/strategies/IssfStandardStrategy';
import { eventsOf } from '../../../../../helpers/eventDefinitions';

// Pins every output of both result readers, including the persisted revisions and the correction bases they
// hand to the correction source, across score overlays, corrections, decisions, classifications and held results.

const EVENT_ID = '10000000-0000-4000-8000-000000000001';
const DECIDED_AT = new Date('2026-09-01T09:00:00.000Z');
const CONFIRMED_AT = new Date('2026-09-01T08:00:00.000Z');

function uuid(prefix: number, index: number): string {
  return `${String(prefix).padStart(8, '0')}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function evidence(shots: readonly number[], linked: boolean): RankingShotEvidence[] {
  return shots.map((score, index) => ({
    shotId: linked ? `shot-${index}` : null,
    ringScore: Math.floor(score),
    decimalScore: linked ? score : null,
    innerTen: linked ? score >= 10.2 : null,
    seriesIndex: Math.floor(index / 10),
    ...(linked && index === 7 ? { scoreConflict: true } : {}),
  }));
}

function qualification(index: number, shots: number[], relay = 1, series?: number[], linked = true): Result {
  const seriesScores =
    series ?? Array.from({ length: 6 }, (_, s) => shots.slice(s * 10, s * 10 + 10).reduce((sum, v) => sum + v, 0));
  const total = seriesScores.reduce((sum, value) => sum + value, 0);
  return Result.reconstruct({
    id: ResultId.create(uuid(2, index)),
    eventId: EventId.create(EVENT_ID),
    participantId: ParticipantId.create(uuid(1, index)),
    playerName: `Athlete ${index}`,
    affiliation: `Club ${index}`,
    totalScore: Math.round(total * 10) / 10,
    seriesScores: seriesScores.map((value) => Math.round(value * 10) / 10),
    shots,
    relayNumber: relay,
    confirmedAt: CONFIRMED_AT,
    status: 'confirmed',
    sourceCompetitionId: 'competition-1',
    familyName: `Family ${index}`,
    sourceLaneId: 'lane-1',
    rankingShots: evidence(shots, linked),
  });
}

function decision(
  index: number,
  participant: number,
  scope: 'QUALIFICATION' | 'FINAL',
  props: Pick<Parameters<typeof ScoringDecision.create>[0], 'type' | 'applicationPolicy'> &
    Partial<Parameters<typeof ScoringDecision.create>[0]>,
): ScoringDecision {
  return ScoringDecision.create({
    id: uuid(9, index),
    eventId: EVENT_ID,
    participantId: uuid(1, participant),
    relayNumber: 1,
    resultScope: scope,
    resultIdAtDecision: uuid(scope === 'FINAL' ? 3 : 2, participant),
    sourceCompetitionId: scope === 'FINAL' ? null : 'competition-1',
    ruleReference: '6.12',
    publicRemark: `Decision ${index}`,
    officialName: 'Jury',
    decidedAt: new Date(DECIDED_AT.getTime() + index * 1000),
    ...props,
  });
}

function corrections(
  byResult: Record<string, (basis: ScoreCorrectionBasis) => Partial<ScoreCorrectionProjection>>,
  bases: ScoreCorrectionBasis[],
): IResultScoreCorrectionSource {
  return {
    project: (basis) => {
      bases.push(basis);
      const change = byResult[basis.resultId]?.(basis) ?? {};
      return {
        shots: basis.shots,
        shotOrigins: basis.shots.map((_, sourceShotIndex) => ({ sourceShotIndex, corrected: false })),
        revision: '',
        ids: [],
        remarks: [],
        issues: [],
        ...change,
      };
    },
  };
}

function replaceFirstShot(scoreX10: number, issues: string[] = []) {
  return (basis: ScoreCorrectionBasis): Partial<ScoreCorrectionProjection> => ({
    shots: basis.shots.map((shot, index) =>
      index === 0 ? { scoreX10, ranking: { ...shot.ranking, decimalScore: scoreX10 / 10, innerTen: false } } : shot,
    ),
    shotOrigins: basis.shots.map((_, sourceShotIndex) => ({ sourceShotIndex, corrected: sourceShotIndex === 0 })),
    revision: 'correction-revision',
    ids: ['correction-1'],
    remarks: ['Jury score correction applied'],
    issues,
  });
}

describe('result reader projection goldens', () => {
  it('pins the Qualification reader outputs, revisions and correction bases', () => {
    const registry = new CompetitionTypeRegistry();
    registry.registerStrategy(new IssfStandardStrategy());
    registry.register(BR60S);
    const results = [
      qualification(1, Array<number>(60).fill(10.5)),
      qualification(2, Array<number>(60).fill(10.4)),
      qualification(3, Array<number>(60).fill(10), 1, undefined, false),
      qualification(4, Array<number>(60).fill(10), 1, undefined, false),
      qualification(5, [10.95, ...Array<number>(59).fill(10.1)], 2),
      qualification(6, Array<number>(60).fill(10.3), 2, [103, 103, 103, 103, 103]),
      qualification(7, Array<number>(60).fill(10.6), 2),
      qualification(8, Array<number>(60).fill(10.2), 2),
    ];
    const entryStatus = (index: number) => (index === 8 ? 'DNF' : 'COMPETING');
    const participants = results.map((result, index) =>
      Participant.create(
        result.participantId,
        result.eventId,
        result.playerName,
        result.affiliation,
        null,
        index,
        result.familyName,
        { teamId: 'team', teamName: 'Team', nationCode: 'JPN', gender: 'F', entryStatus: entryStatus(index + 1) },
      ),
    );
    const decisions = [
      decision(1, 1, 'QUALIFICATION', { type: 'WARNING', applicationPolicy: 'NONE' }),
      decision(2, 1, 'QUALIFICATION', {
        type: 'ANNUL_SHOT',
        applicationPolicy: 'SPECIFIC_SHOT',
        seriesIndex: 0,
        shotIndex: 0,
      }),
      decision(3, 7, 'QUALIFICATION', { type: 'WARNING', applicationPolicy: 'NONE' }),
    ];
    const overlays: ResultClassificationOverlay[] = [
      {
        participantId: uuid(1, 7),
        classificationCode: 'DSQ',
        decisionIds: ['sanction-1'],
        publicRemarks: ['DSQ — championship sanction'],
      },
    ];
    const scoreHistories = new Map<string, QualificationScoreOverlayHistory>([
      [
        uuid(2, 2),
        {
          revision: 'overlay-revision-2',
          active: [
            {
              id: 'malfunction-2',
              sourceDigest: qualificationScoreSourceDigest(results[1]!),
              seriesIndex: 1,
              shotsX10: Array<number>(10).fill(100),
              rankingShots: evidence(Array<number>(10).fill(10), true).map((shot) => ({ ...shot, seriesIndex: 1 })),
              publicRemark: 'Malfunction series replaced',
              issues: [],
            },
          ],
        },
      ],
      [
        uuid(2, 3),
        {
          revision: 'overlay-revision-3',
          active: [
            {
              id: 'malfunction-3',
              sourceDigest: 'stale',
              seriesIndex: 0,
              shotsX10: Array<number>(10).fill(100),
              rankingShots: [],
              publicRemark: 'Stale replacement',
              issues: ['Replacement awaits review'],
            },
          ],
        },
      ],
    ]);
    const bases: ScoreCorrectionBasis[] = [];
    const reader = new QualificationResultsReader(
      eventsOf(BR60S),
      {
        findByEventId: () => results,
        findByEventIdAndRelay: (_eventId: string, relay: number) =>
          results.filter((result) => result.relayNumber === relay),
      } as unknown as IResultRepository,
      { findByEventId: () => decisions } as unknown as IScoringDecisionRepository,
      registry,
      { findByEventId: () => participants },
      { findByEventId: () => overlays },
      { forResult: (result) => scoreHistories.get(result.id.value) ?? { revision: '', active: [] } },
      corrections(
        {
          [uuid(2, 2)]: replaceFirstShot(109),
          [uuid(2, 5)]: replaceFirstShot(90, ['Jury evidence changed']),
          [uuid(2, 6)]: (basis) => ({ revision: 'withdrawn-only', issues: [`${basis.issues.length} basis issues`] }),
        },
        bases,
      ),
    );

    expect(sha256Json(reader.getByEvent(EVENT_ID))).toMatchInlineSnapshot(
      `"a8f94a4bf65011ba15dbbafa2be1d654d2a671ffad7fb419d440caa085592de4"`,
    );
    expect(sha256Json(reader.getProjectionsByEvent(EVENT_ID).map((item) => item.display))).toMatchInlineSnapshot(
      `"1e68211693180b7cdc04c11dea8fa3f28502ac3c9391ad2c95082c76ede01e9a"`,
    );
    expect(sha256Json(reader.getByRelay(EVENT_ID, 2))).toMatchInlineSnapshot(
      `"3389c47b7f6493579cac3d98a45bac7429bf38e3dfdcf3aa7ef28877025c05da"`,
    );
    expect(sha256Json(reader.getByEvent(EVENT_ID).map((result) => result.revision))).toMatchInlineSnapshot(
      `"67a3310769c16cff968713a7dd600d5e8e870e5f43edb7e27e572fefc6528153"`,
    );
    expect(sha256Json(bases)).toMatchInlineSnapshot(
      `"247636fc0677280da3cde146ad4e4711764475f3a9e91d0bcfa0ca70119119c1"`,
    );
  });

  it('pins the Final reader outputs, revisions and correction bases', () => {
    const final = (
      index: number,
      stage1: number[],
      stage2: number[],
      finalRank: number,
      status: FinalResultStatus = 'finished',
    ) =>
      FinalResult.reconstruct({
        id: FinalResultId.create(uuid(3, index)),
        eventId: EventId.create(EVENT_ID),
        participantId: ParticipantId.create(uuid(1, index)),
        playerName: `Finalist ${index}`,
        affiliation: `Club ${index}`,
        firingPointNumber: index,
        stage1Shots: stage1,
        stage1Total: Math.round(stage1.reduce((sum, value) => sum + value, 0) * 10) / 10,
        stage2Shots: stage2,
        stage2Total: Math.round(stage2.reduce((sum, value) => sum + value, 0) * 10) / 10,
        totalScore: Math.round([...stage1, ...stage2].reduce((sum, value) => sum + value, 0) * 10) / 10,
        finalRank,
        eliminatedAtShot: finalRank > 2 ? 10 + finalRank : undefined,
        remarks: index === 1 ? 'Shoot-off won' : '',
        status,
      });
    const results = [
      final(1, Array<number>(10).fill(10.5), [10.6, 10.4], 1),
      final(2, Array<number>(10).fill(10.4), [10.6, 10.4], 2),
      final(3, Array<number>(10).fill(10.3), [10.1], 3),
      final(4, [10.95, ...Array<number>(9).fill(10.2)], [], 4),
      final(5, Array<number>(10).fill(10.1), [], 5),
      final(6, Array<number>(6).fill(10), [], 0, 'in_progress'),
    ];
    const decisions = [
      decision(11, 1, 'FINAL', {
        type: 'ANNUL_SHOT',
        applicationPolicy: 'SPECIFIC_SHOT',
        seriesIndex: 0,
        shotIndex: 0,
        relayNumber: 1,
      }),
      decision(12, 2, 'FINAL', { type: 'REMARK', applicationPolicy: 'NONE', relayNumber: 1 }),
    ];
    const overlays: ResultClassificationOverlay[] = [
      {
        participantId: uuid(1, 3),
        classificationCode: 'DQB',
        decisionIds: ['sanction-3'],
        publicRemarks: ['DQB — championship sanction'],
      },
    ];
    const bases: ScoreCorrectionBasis[] = [];
    const reader = new FinalResultsReader(
      eventsOf(BR60S_FINAL),
      { findByEventId: () => results } as unknown as IFinalResultRepository,
      { findByEventId: () => decisions } as unknown as IScoringDecisionRepository,
      { findByEventId: () => [] } as unknown as IFinalPlacementReviewRepository,
      { findByEventId: () => overlays },
      corrections(
        {
          [uuid(3, 2)]: replaceFirstShot(109),
          [uuid(3, 5)]: replaceFirstShot(95, ['Jury evidence changed']),
        },
        bases,
      ),
    );

    expect(sha256Json(reader.getSnapshot(EVENT_ID))).toMatchInlineSnapshot(
      `"419707ee7bb1a1d231269cd420ff898e29dd4ecfefb88b7e212b01ef438d2bb3"`,
    );
    expect(sha256Json(reader.projectSnapshot(EVENT_ID).display)).toMatchInlineSnapshot(
      `"b0ca3b592e531bacf77f344af6908b1e7756218ad504c3c834f5ee99ecc297ad"`,
    );
    expect(sha256Json(reader.getByEvent(EVENT_ID).map((result) => result.scoringRevision))).toMatchInlineSnapshot(
      `"3625c18b6e60d2d2a8671badfa5d5d4fc204624942a43bb1e3f5e1c67d1d71af"`,
    );
    expect(sha256Json(bases)).toMatchInlineSnapshot(
      `"40d0a82f0ed0333164a5fd3a4c158781c0499b2d4bca6b0f8c15a830ed653ff2"`,
    );
  });
});
