// SPDX-License-Identifier: MIT
import type { FinalPlacingReturnPaper } from '@/shared/ipc/contracts/finalPlacementReview.contract';

import type { PlacingReturnBranch } from './FinalPlacingReturn';

/** The filed supplementary returns of an event and the stored records a return is checked against. */
export interface IFinalPlacingReturnRepository {
  /** Runs the work in one immediate write transaction. */
  write<T>(work: () => T): T;
  branches(eventId: string): PlacingReturnBranch[];
  branch(id: string, eventId: string): PlacingReturnBranch | undefined;
  branchByReceipt(eventId: string, receiptId: string): PlacingReturnBranch | undefined;
  add(branch: PlacingReturnBranch & { readonly eventId: string; readonly receiptId: string }): void;
  ruleEditionMatches(eventId: string, rulePack: FinalPlacingReturnPaper['rulePack']): boolean;
  filedResult(resultId: string, eventId: string, participantId: string, sourceCompetitionId: string): boolean;
}
