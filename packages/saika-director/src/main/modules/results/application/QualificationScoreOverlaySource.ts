import type { RankingShotEvidence } from '@/shared/competitionTypes';
import { seriesIndexOfShot, type QualificationSeriesLayout } from '../domain/FiledSeriesLayout';
import type { Result } from '../domain/Result';
import { sha256Json } from '@/main/domain/sha256Json';

/** Consumer-owned port. The result reader does not know which official workflow produced a replacement. */
export interface QualificationScoreOverlay {
  readonly id: string;
  readonly sourceDigest: string;
  readonly seriesIndex: number;
  readonly shotsX10: readonly number[];
  readonly rankingShots: readonly RankingShotEvidence[];
  readonly publicRemark: string;
  readonly issues: readonly string[];
}
export interface QualificationScoreOverlayHistory {
  readonly revision: string;
  readonly active: readonly QualificationScoreOverlay[];
}
export interface IQualificationScoreOverlaySource {
  forResult(result: Result): QualificationScoreOverlayHistory;
}

/** Binding includes identities and source evidence; confirmation status alone does not change the score. */
export function qualificationScoreSourceDigest(result: Result): string {
  return sha256Json({
    id: result.id.value,
    eventId: result.eventId.value,
    participantId: result.participantId.value,
    relayNumber: result.relayNumber,
    competitionId: result.sourceCompetitionId,
    total: result.totalScore,
    series: result.seriesScores,
    shots: result.shots,
    evidence: result.rankingShots,
  });
}

// Preserve a missing shot's score and series without borrowing another shot's identity or inner ten.
export function missingQualificationEvidence(
  layout: QualificationSeriesLayout,
  index: number,
  scoreX10: number,
): RankingShotEvidence {
  return {
    shotId: null,
    ringScore: Math.floor(scoreX10 / 10),
    decimalScore: null,
    innerTen: null,
    seriesIndex: layout.irregular
      ? Math.floor(index / layout.evenShare)
      : seriesIndexOfShot(layout.seriesShotCounts, index),
  };
}

/** The filed scores with the active score overlays applied, and the source digest the overlays are bound to. */
export function applyQualificationScoreOverlays(
  result: Result,
  history: QualificationScoreOverlayHistory,
  layout: QualificationSeriesLayout,
) {
  const shotsX10 = result.shots.map((shot) => Math.round(shot * 10));
  const seriesScoresX10 = result.seriesScores.map((score) => Math.round(score * 10));
  const filedRankingShots = result.rankingShots.flatMap((shot, index) => {
    if (shot !== null) return [shot];
    const score = shotsX10[index];
    return score === undefined ? [] : [missingQualificationEvidence(layout, index, score)];
  });
  const rankingShots = [...filedRankingShots];
  const issues: string[] = [];
  const ids: string[] = [];
  const remarks: string[] = [];
  const sourceDigest = qualificationScoreSourceDigest(result);
  // An irregular row has no series a replacement could take the place of.
  const seriesShotCounts = layout.irregular ? null : layout.seriesShotCounts;
  let totalScoreX10 = Math.round(result.totalScore * 10);
  for (const overlay of history.active) {
    const duplicate = history.active.filter((other) => other.seriesIndex === overlay.seriesIndex).length > 1;
    const seriesSize = seriesShotCounts?.[overlay.seriesIndex];
    if (
      overlay.issues.length ||
      overlay.sourceDigest !== sourceDigest ||
      duplicate ||
      !seriesShotCounts ||
      seriesSize === undefined ||
      !Number.isInteger(overlay.seriesIndex) ||
      overlay.seriesIndex < 0 ||
      overlay.seriesIndex >= seriesScoresX10.length ||
      overlay.shotsX10.length !== seriesSize ||
      overlay.rankingShots.length !== seriesSize ||
      overlay.shotsX10.some((score) => !Number.isSafeInteger(score) || score < 0)
    ) {
      issues.push(`Score application ${overlay.id} requires reconciliation`, ...overlay.issues);
      continue;
    }
    const start = seriesShotCounts.slice(0, overlay.seriesIndex).reduce((sum, count) => sum + count, 0);
    const total = overlay.shotsX10.reduce((sum, score) => sum + score, 0);
    totalScoreX10 += total - seriesScoresX10[overlay.seriesIndex]!;
    seriesScoresX10[overlay.seriesIndex] = total;
    shotsX10.splice(start, seriesSize, ...overlay.shotsX10);
    // Preserve slots even when source evidence was incomplete.
    while (rankingShots.length < shotsX10.length) {
      const index = rankingShots.length;
      rankingShots.push(missingQualificationEvidence(layout, index, shotsX10[index]!));
    }
    rankingShots.splice(start, seriesSize, ...overlay.rankingShots);
    ids.push(overlay.id);
    remarks.push(overlay.publicRemark);
  }
  return {
    sourceDigest,
    totalScoreX10,
    seriesScoresX10,
    shotsX10,
    filedRankingShots,
    rankingShots,
    issues,
    ids,
    remarks,
  };
}
