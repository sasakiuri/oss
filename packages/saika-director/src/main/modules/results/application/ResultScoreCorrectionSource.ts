// SPDX-License-Identifier: MIT
import type { ResultScope } from '@/shared/ipc/contracts';

import {
  getMatchSeriesShotCounts,
  type CompetitionTypeDefinition,
  type RankingShotEvidence,
} from '@/shared/competitionTypes';

import { seriesIndexOfShot, type QualificationSeriesLayout } from '../domain/FiledSeriesLayout';
import type { FinalResult } from '../domain/FinalResult';
import type { Result } from '../domain/Result';

import {
  applyQualificationScoreOverlays,
  type QualificationScoreOverlayHistory,
} from './QualificationScoreOverlaySource';
import { sha256Json } from '@/main/domain/sha256Json';

export const FILED_RESULT_UNIT_ISSUE = 'The filed result contains a value outside the adopted scoring unit';

export function filedResultUnitIssues(result: Result | FinalResult, definition: CompetitionTypeDefinition): string[] {
  const hitCount = definition.resultProjection?.type === 'HIT_MISS';
  const scale = hitCount ? 1 : 10 ** definition.scoring.precision;
  const maxValue = hitCount ? 1 : definition.scoring.precision === 0 ? 10 : 10.9;
  const validUnit = (value: number) => Number.isFinite(value) && Math.round(value * scale) / scale === value;
  const validEntry = (value: number) => value >= definition.scoring.minScore && value <= maxValue && validUnit(value);
  const sum = (parts: readonly number[]) => parts.reduce((total, value) => total + value, 0);
  // Older records may contain the exact binary sum of their valid decimal entries.
  const validTotal = (value: number, parts: readonly number[]) => validUnit(value) || value === sum(parts);
  if ('shots' in result) {
    const entries = result.shots;
    if (!entries.every(validEntry)) return [FILED_RESULT_UNIT_ISSUE];
    const counts = getMatchSeriesShotCounts(definition);
    let start = 0;
    const seriesValid = result.seriesScores.every((total, index) => {
      const count = counts[index] ?? 0;
      const valid = validUnit(total) || validTotal(total, entries.slice(start, start + count));
      start += count;
      return valid;
    });
    return seriesValid && (validTotal(result.totalScore, result.seriesScores) || result.totalScore === sum(entries))
      ? []
      : [FILED_RESULT_UNIT_ISSUE];
  }
  const valid =
    result.stage1Shots.every(validEntry) &&
    result.stage2Shots.every(validEntry) &&
    validTotal(result.stage1Total, result.stage1Shots) &&
    validTotal(result.stage2Total, result.stage2Shots) &&
    validTotal(result.totalScore, [result.stage1Total, result.stage2Total]);
  return valid ? [] : [FILED_RESULT_UNIT_ISSUE];
}

export interface CorrectableShot {
  readonly scoreX10: number;
  readonly ranking: RankingShotEvidence;
}
export interface ScoreCorrectionBasis {
  readonly resultScope: ResultScope;
  readonly resultId: string;
  readonly eventId: string;
  readonly participantId: string;
  readonly relayNumber: number;
  readonly competitionId: string | null;
  readonly sourceRevision: string;
  readonly seriesShotCounts: readonly number[];
  readonly shots: readonly CorrectableShot[];
  readonly issues: readonly string[];
}
export interface ScoreCorrectionProjection {
  readonly shots: readonly CorrectableShot[];
  readonly shotOrigins: readonly { readonly sourceShotIndex: number | null; readonly corrected: boolean }[];
  readonly revision: string;
  readonly ids: readonly string[];
  readonly remarks: readonly string[];
  readonly issues: readonly string[];
}
/** Consumer-owned projection port, independent from the originating adjudication workflow. */
export interface IResultScoreCorrectionSource {
  project(basis: ScoreCorrectionBasis): ScoreCorrectionProjection;
}
export const noResultScoreCorrections: IResultScoreCorrectionSource = {
  project: (basis) => ({
    shots: basis.shots,
    shotOrigins: basis.shots.map((_, sourceShotIndex) => ({ sourceShotIndex, corrected: false })),
    revision: '',
    ids: [],
    remarks: [],
    issues: [],
  }),
};
/** The basis of a Qualification correction: the filed result with its score overlays, without held-unit issues. */
export function qualificationCorrectionBasis(
  result: Result,
  history: QualificationScoreOverlayHistory,
  layout: QualificationSeriesLayout,
  base: ReturnType<typeof applyQualificationScoreOverlays> = applyQualificationScoreOverlays(result, history, layout),
): ScoreCorrectionBasis {
  // An irregular row keeps its even share as its stored bases record it, and cannot be corrected.
  const seriesShotCounts = layout.irregular ? result.seriesScores.map(() => layout.evenShare) : layout.seriesShotCounts;
  const seriesIndexOf = (index: number) =>
    layout.irregular ? Math.floor(index / layout.evenShare) : seriesIndexOfShot(layout.seriesShotCounts, index);
  return {
    resultScope: 'QUALIFICATION',
    resultId: result.id.value,
    eventId: result.eventId.value,
    participantId: result.participantId.value,
    relayNumber: result.relayNumber,
    competitionId: result.sourceCompetitionId,
    sourceRevision: sha256Json([base.sourceDigest, history.revision]),
    seriesShotCounts: [...seriesShotCounts],
    shots: base.shotsX10.map((scoreX10, index) => ({
      scoreX10,
      ranking: base.rankingShots[index] ?? {
        shotId: null,
        ringScore: Math.floor(scoreX10 / 10),
        decimalScore: null,
        innerTen: null,
        seriesIndex: seriesIndexOf(index),
      },
    })),
    issues: [...base.issues, ...(layout.irregular ? ['Reconcile the source series layout'] : [])],
  };
}
/**
 * Stored Final correction bases hash the result as it was first released, when every restored Final result
 * carried this fixed stage layout. It describes nothing about the result; it only keeps the stored revisions.
 */
const RELEASED_FINAL_STAGE_LAYOUT = {
  stage1TotalShots: 10,
  stage2TotalShots: 14,
  stage2ShotsPerSeries: 2,
  maxParticipants: 8,
} as const;

export function finalCorrectionBasis(result: FinalResult, seriesShotCounts: readonly number[]): ScoreCorrectionBasis {
  const scores = [...result.stage1Shots, ...result.stage2Shots];
  return {
    resultScope: 'FINAL',
    resultId: result.id.value,
    eventId: result.eventId.value,
    participantId: result.participantId.value,
    relayNumber: 1,
    competitionId: null,
    sourceRevision: sha256Json({ ...result, stageConfig: RELEASED_FINAL_STAGE_LAYOUT }),
    seriesShotCounts,
    shots: scores.map((score, index) => ({
      scoreX10: Math.round(score * 10),
      ranking: {
        shotId: null,
        ringScore: Math.floor(score),
        decimalScore: null,
        innerTen: null,
        seriesIndex: seriesIndexOfShot(seriesShotCounts, index),
      },
    })),
    issues: [],
  };
}
