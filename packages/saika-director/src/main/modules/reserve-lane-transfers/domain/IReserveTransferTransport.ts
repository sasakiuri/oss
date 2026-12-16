// SPDX-License-Identifier: MIT
import { defineCommand } from '@/main/shared-infra/cqrs/CommandBus';
import type {
  ReserveLaneTransferAction,
  ReserveLaneTransferBundle,
} from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

export interface ReserveTransferGrant {
  id: string;
  transferId: string;
  remainingSeconds: number;
  unlimitedSightingShots: boolean;
  officialName: string;
  statement: string;
}
/** One step of a reserve Lane transfer, sent to the Lane it addresses. */
export interface ReserveLaneTransferInput {
  readonly competitionId: string;
  readonly laneId: string;
  readonly transfer: ReserveLaneTransferAction;
}

/** The transfer's target Lane, whose MATCH is resumed. */
export interface ReserveTransferLaneInput {
  readonly competitionId: string;
  readonly laneId: string;
  readonly transferId: string;
}

/** The target Lane with the official's grant for restarting its timer. */
export interface ResumeReserveLaneInput extends ReserveTransferLaneInput {
  readonly grant: ReserveTransferGrant;
}

export const TransferReserveLaneToken = defineCommand<ReserveLaneTransferInput, ReserveLaneTransferBundle>(
  'TransferReserveLaneTransport',
);
export const ResumeReserveLaneToken = defineCommand<ResumeReserveLaneInput, void>('ResumeReserveLaneTransport');
export const ResumeReserveMatchToken = defineCommand<ReserveTransferLaneInput, void>('ResumeReserveMatchTransport');
export interface IReserveTransferTransport {
  transfer(input: ReserveLaneTransferInput): Promise<ReserveLaneTransferBundle>;
  resume(input: ResumeReserveLaneInput): Promise<void>;
  resumeMatch(input: ReserveTransferLaneInput): Promise<void>;
}
