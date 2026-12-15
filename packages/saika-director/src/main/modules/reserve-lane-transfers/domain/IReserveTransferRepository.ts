// SPDX-License-Identifier: MIT
import type { ReserveLaneTransferRequest } from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

/**
 * The journal of a transfer: each completed step once, and ATTEMPTED and FAILED for every try. A transfer is
 * settled once its target is active or it is cancelled.
 */
export type ReserveTransferOperation =
  | 'SOURCE_PREPARED'
  | 'TARGET_STAGED'
  | 'SOURCE_RETIRED'
  | 'TARGET_ACTIVE'
  | 'RESUME_AUTHORIZED'
  | 'RESUMED'
  | 'MATCH_RESUMED'
  | 'SOURCE_CANCELLED'
  | 'TARGET_CANCELLED'
  | 'CANCELLED'
  | 'ATTEMPTED'
  | 'FAILED';

export interface ReserveTransferEntry {
  id: string;
  transferId: string;
  operation: ReserveTransferOperation;
  recordedAt: string;
  detail: unknown;
}
export interface IReserveTransferRepository {
  create(request: ReserveLaneTransferRequest): void;
  find(id: string): ReserveLaneTransferRequest | null;
  list(competitionId: string): readonly ReserveLaneTransferRequest[];
  entries(id: string): readonly ReserveTransferEntry[];
  append(entry: ReserveTransferEntry): void;
  /** Grows with each target activation, so a reader can tell that a transfer completed since it last looked. */
  activationRevision(): number;
}

/** Whether the transfer has finished: its target Lane is active or the transfer was cancelled. */
export function isTransferSettled(entries: readonly ReserveTransferEntry[]): boolean {
  return entries.some((entry) => entry.operation === 'TARGET_ACTIVE' || entry.operation === 'CANCELLED');
}
