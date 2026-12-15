// SPDX-License-Identifier: MIT
import type { FinalResultsSnapshot } from '@/main/modules/results';
import type { FiledPlacingReturn, FinalPlacingReturnPaper } from '@/shared/ipc/contracts/finalPlacementReview.contract';

/** A filed supplementary return: the original it was filed from and the scoring revision it answers. */
export type PlacingReturnBranch = Pick<
  FiledPlacingReturn,
  'id' | 'fileId' | 'scoringRevision' | 'recordedBy' | 'recordedAt'
>;

/** What the stored event and Final results say about a return's rows. */
export interface PlacingReturnRecords {
  /** Whether the event is filed under the Rule Pack edition the return names. */
  ruleEditionMatches(): boolean;
  /** Whether a Final result with this ID, participant and source competition is filed for the event. */
  filedResult(row: FinalPlacingReturnPaper['rows'][number]): boolean;
}

/** A receipt is filed once: a retry must name the same original and scoring revision. */
export function assertSameFiling(
  prior: PlacingReturnBranch,
  input: { readonly fileId: string; readonly scoringRevision: string },
): void {
  if (prior.fileId !== input.fileId || prior.scoringRevision !== input.scoringRevision) {
    throw new Error('Supplementary return receipt already filed with another original or scoring revision');
  }
}

/**
 * A supplementary return reorders tied, finished Final records of its event and Rule Pack edition: every row has an
 * equal ordinary total, and the returned places are the set of places the tied participants held.
 */
export function assertPlacingReturn(
  paper: FinalPlacingReturnPaper,
  snapshot: FinalResultsSnapshot,
  records: PlacingReturnRecords,
): void {
  if (paper.eventId !== snapshot.eventId) throw new Error('Supplementary return event does not match');
  if (!records.ruleEditionMatches())
    throw new Error('Supplementary return rule edition does not match the filed event');
  const results = new Map(snapshot.results.map((result) => [result.id, result]));
  const originalRanks = new Set<number>();
  const returnedRanks = new Set(paper.rows.map((row) => row.rank));
  for (const row of paper.rows) {
    const result = results.get(row.resultId);
    if (
      !result ||
      !records.filedResult(row) ||
      result.participantId !== row.participantId ||
      result.classificationCode !== null ||
      result.status === 'in_progress' ||
      result.totalScore !== row.ordinaryTotal ||
      row.ordinaryTotal !== paper.rows[0]?.ordinaryTotal
    ) {
      throw new Error('Supplementary return requires matching finished records with equal ordinary totals');
    }
    originalRanks.add(result.rank);
  }
  if (
    originalRanks.size !== paper.rows.length ||
    returnedRanks.size !== originalRanks.size ||
    [...originalRanks].some((rank) => !returnedRanks.has(rank))
  ) {
    throw new Error('Supplementary return must preserve the set of places for the tied participants');
  }
}
