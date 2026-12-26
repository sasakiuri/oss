// SPDX-License-Identifier: Apache-2.0
import type { ReserveTransferGrant } from '@/shared/ipc/contracts/reserveLaneTransfers.contract';
import type {
  ReserveLaneTransferBundle,
  ReserveLaneTransferRequest,
} from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

/**
 * The journal of a transfer: each completed step once, and ATTEMPTED and FAILED for every try. A transfer is
 * settled once its target is active or it is cancelled.
 */
export type BundleOperation =
  'SOURCE_PREPARED' | 'TARGET_STAGED' | 'SOURCE_RETIRED' | 'TARGET_ACTIVE' | 'SOURCE_CANCELLED' | 'TARGET_CANCELLED';
export type ResumeOperation = 'RESUMED' | 'MATCH_RESUMED';
type TransferStep = BundleOperation | ResumeOperation;

export type TransferRecord =
  | { operation: BundleOperation; detail: ReserveLaneTransferBundle }
  | { operation: ResumeOperation; detail: null }
  | { operation: 'RESUME_AUTHORIZED'; detail: ReserveTransferGrant }
  | { operation: 'CANCELLED'; detail: { id: string; officialName: string; statement: string } }
  | { operation: 'ATTEMPTED'; detail: { operation: TransferStep } }
  | { operation: 'FAILED'; detail: { operation: TransferStep; reason: string } };

/** Existing journal details are checked only when a workflow needs them. */
export interface ReserveTransferEntry {
  operation: TransferRecord['operation'];
  detail: unknown;
}
export type NewTransferEntry = TransferRecord & { id: string; transferId: string; recordedAt: string };
export interface IReserveTransferRepository {
  create(request: ReserveLaneTransferRequest): void;
  find(id: string): ReserveLaneTransferRequest | null;
  list(competitionId: string): readonly ReserveLaneTransferRequest[];
  entriesByTransfer(ids: readonly string[]): ReadonlyMap<string, readonly ReserveTransferEntry[]>;
  entries(id: string): readonly ReserveTransferEntry[];
  append(entry: NewTransferEntry): void;
  /** Grows with each target activation, so a reader can tell that a transfer completed since it last looked. */
  activationRevision(): number;
}

/** Whether the transfer has finished: its target Lane is active or the transfer was cancelled. */
export function isTransferSettled(entries: readonly ReserveTransferEntry[]): boolean {
  return entries.some((entry) => entry.operation === 'TARGET_ACTIVE' || entry.operation === 'CANCELLED');
}
