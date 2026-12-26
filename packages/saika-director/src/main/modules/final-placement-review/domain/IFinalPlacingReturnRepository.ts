// SPDX-License-Identifier: Apache-2.0

import type { PlacingReturnBranch } from './FinalPlacingReturn';

/** The filed supplementary returns of an event. */
export interface IFinalPlacingReturnRepository {
  /** Runs the work in one immediate write transaction. */
  write<T>(work: () => T): T;
  branches(eventId: string): PlacingReturnBranch[];
  branch(id: string, eventId: string): PlacingReturnBranch | undefined;
  branchByReceipt(eventId: string, receiptId: string): PlacingReturnBranch | undefined;
  add(branch: PlacingReturnBranch & { readonly eventId: string; readonly receiptId: string }): void;
}
