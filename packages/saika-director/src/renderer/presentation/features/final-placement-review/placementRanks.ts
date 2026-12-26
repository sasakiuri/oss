// SPDX-License-Identifier: Apache-2.0
import type { FiledPlacingReturn, FinalPlacementReviewStatusDto } from '@/shared/ipc/contracts';

type ReviewedResult = FinalPlacementReviewStatusDto['results'][number];

/** The filed supplementary returns of the event and the originals a new return can be filed from. */
export interface ReturnRegister {
  readonly attachments: { id: string; fileName: string }[];
  readonly branches: FiledPlacingReturn[];
}

/** The rank the official enters for each participant, as text. */
export type PlacementRanks = Record<string, string>;

/** The results that take a reviewed rank: a classified result keeps its classification. */
function rankedResults(results: readonly ReviewedResult[]): ReviewedResult[] {
  return results.filter((result) => result.classificationCode === null);
}

/** The ranks of the loaded status: the projected rank, else the source rank. */
export function statusRanks(results: readonly ReviewedResult[]): PlacementRanks {
  return Object.fromEntries(
    rankedResults(results).map((result) => [result.participantId, String(result.rank || result.sourceRank)]),
  );
}

/** The source ranks, before any placement review. */
export function sourceRanks(results: readonly ReviewedResult[]): PlacementRanks {
  return Object.fromEntries(rankedResults(results).map((result) => [result.participantId, String(result.sourceRank)]));
}

/** The places of a supplementary return; a result it does not list keeps its projected rank. */
export function returnRanks(
  results: readonly ReviewedResult[],
  branch: FiledPlacingReturn | undefined,
): PlacementRanks {
  const proposed = new Map(branch?.paper.rows.map((row) => [row.resultId, row.rank]));
  return Object.fromEntries(results.map((row) => [row.participantId, String(proposed.get(row.id) ?? row.rank)]));
}

/** The explicit placements to record: one per result without a classification. */
export function placementsInput(results: readonly ReviewedResult[], ranks: PlacementRanks) {
  return rankedResults(results).map((result) => ({
    resultId: result.id,
    participantId: result.participantId,
    rank: Number.parseInt(ranks[result.participantId] ?? '', 10),
  }));
}
