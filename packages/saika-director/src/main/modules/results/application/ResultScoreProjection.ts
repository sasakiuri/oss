// SPDX-License-Identifier: Apache-2.0
import {
  ScoringDecisionProjector,
  type ScoreDecisionProjection,
  type ScoringDecision,
} from '@/main/modules/scoring-decisions';
import { sumScoresBySeries, type RankingShotEvidence } from '@/shared/competitionTypes';

import {
  applyResultClassificationOverlay,
  type ResultClassificationOverlay,
} from './ResultClassificationOverlaySource';
import type { CorrectableShot } from './ResultScoreCorrectionSource';

/** A filed result's scores on their way to the published projection, before scoring decisions. */
interface ProjectableScores {
  readonly totalScoreX10: number;
  readonly seriesScoresX10: readonly number[];
  readonly shotsX10: readonly number[];
  readonly rankingShots: readonly RankingShotEvidence[];
}

/** The scoring decisions and wider-scoped classifications an event's results are projected with. */
interface EventProjectionInputs {
  decisions(key: string): readonly ScoringDecision[];
  classification(participantId: string): ResultClassificationOverlay | undefined;
}

export function eventProjectionInputs(
  decisions: readonly ScoringDecision[],
  classifications: readonly ResultClassificationOverlay[],
  keyOf: (decision: ScoringDecision) => string,
): EventProjectionInputs {
  const decisionsByKey = new Map<string, ScoringDecision[]>();
  for (const decision of decisions) {
    const key = keyOf(decision);
    const history = decisionsByKey.get(key) ?? [];
    history.push(decision);
    decisionsByKey.set(key, history);
  }
  const classificationsByParticipant = new Map(
    classifications.map((classification) => [classification.participantId, classification]),
  );
  return {
    decisions: (key) => decisionsByKey.get(key) ?? [],
    classification: (participantId) => classificationsByParticipant.get(participantId),
  };
}

/** Takes a correction's shots and moves the total and each series by the difference those shots make. */
export function withCorrectedShots(
  scores: ProjectableScores,
  seriesShotCounts: readonly number[],
  corrected: readonly CorrectableShot[],
): ProjectableScores {
  const correctedX10 = corrected.map((shot) => shot.scoreX10);
  const before = sumScoresBySeries(scores.shotsX10, seriesShotCounts);
  const after = sumScoresBySeries(correctedX10, seriesShotCounts);
  return {
    totalScoreX10: scores.totalScoreX10 + sum(correctedX10) - sum(scores.shotsX10),
    seriesScoresX10: scores.seriesScoresX10.map((score, index) => score + after[index]! - before[index]!),
    shotsX10: correctedX10,
    rankingShots: corrected.map((shot) => shot.ranking),
  };
}

const decisionProjector = new ScoringDecisionProjector();

/** Applies the result's scoring decisions, then a wider-scoped classification, to its scores. */
export function projectDecisions(
  scores: ProjectableScores,
  layout: { readonly shotsPerSeries: number } | { readonly seriesShotCounts: readonly number[] },
  history: readonly ScoringDecision[],
  classification: ResultClassificationOverlay | undefined,
): ScoreDecisionProjection {
  return applyResultClassificationOverlay(
    decisionProjector.project(
      {
        totalScoreX10: scores.totalScoreX10,
        seriesScoresX10: scores.seriesScoresX10,
        shotsX10: scores.shotsX10,
        ...layout,
      },
      history,
    ),
    classification,
  );
}

function sum(scores: readonly number[]): number {
  return scores.reduce((total, score) => total + score, 0);
}
