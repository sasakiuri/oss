// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual } from 'node:util';
import {
  ReserveLaneTransferActionSchema,
  ReserveLaneTransferBundleSchema,
  type ReserveLaneTransferBundle,
} from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

import type { ReserveLaneTransferInput } from '@/main/modules/reserve-lane-transfers';

import { roundTypeOf, type CompetitionStateRegistry } from './CompetitionStateRegistry';
import type { DirectorCommandPort } from './DirectorCommandPort';

export type ReserveLaneTransferContext = Pick<
  CompetitionStateRegistry,
  'requireCompetitionPhase' | 'requireCompetitionLane' | 'getLane' | 'retainCompetitionState'
>;

/** Moves a competitor's Lane state to a reserve Lane, one Lane-addressed step at a time. */
export class ReserveLaneTransferCommands {
  constructor(
    private readonly commands: DirectorCommandPort,
    private readonly context: ReserveLaneTransferContext,
  ) {}

  async transferReserveLane(input: ReserveLaneTransferInput): Promise<ReserveLaneTransferBundle> {
    const competition = this.context.requireCompetitionPhase(
      input.competitionId,
      'MATCH',
      'transfer to a reserve Lane',
    );
    if (roundTypeOf(competition) === 'Final')
      throw new Error('Final state transfer requires a separate recovery protocol');
    this.context.requireCompetitionLane(input.competitionId, input.laneId);
    if (
      !['CANCEL_SOURCE', 'CANCEL_TARGET'].includes(input.transfer.operation) &&
      this.context.getLane(input.laneId)?.safetyState?.status !== 'STOPPED'
    )
      throw new Error('Apply and retain the Lane safety STOP during transfer');
    const transfer = ReserveLaneTransferActionSchema.parse(input.transfer);
    const command = this.commands.command('reserve-lane-transfer', { transfer });
    const result = await this.commands.publishCompetitionLaneCommand(input.competitionId, input.laneId, command);
    const response = result.lanes.find((lane) => lane.laneId === input.laneId);
    if (!result.success || response?.status !== 'done')
      throw new Error(response?.error?.message ?? 'Reserve transfer was not acknowledged; retry the same transfer');
    const bundle = ReserveLaneTransferBundleSchema.parse(response.data?.bundle);
    const expectedId =
      transfer.operation === 'PREPARE_SOURCE'
        ? transfer.request.id
        : 'bundle' in transfer
          ? transfer.bundle.request.id
          : transfer.id;
    if (bundle.request.id !== expectedId || bundle.request.competitionId !== input.competitionId)
      throw new Error('Lane acknowledged a different transfer');
    if (transfer.operation === 'PREPARE_SOURCE' && JSON.stringify(bundle.request) !== JSON.stringify(transfer.request))
      throw new Error('Lane returned different transfer instructions');
    if (
      transfer.operation !== 'PREPARE_SOURCE' &&
      bundle.digest !== ('bundle' in transfer ? transfer.bundle.digest : transfer.digest)
    )
      throw new Error('Lane acknowledged another transfer snapshot');
    if (transfer.operation === 'RETIRE_SOURCE') {
      // The competition queue serializes local commands, but retained MQTT updates can arrive during the ACK.
      const current = this.context.requireCompetitionPhase(input.competitionId, 'MATCH', 'retire a transfer source');
      this.context.requireCompetitionLane(input.competitionId, input.laneId);
      if (
        current.competitionTypeId !== competition.competitionTypeId ||
        current.competitionUnit !== competition.competitionUnit ||
        current.roundName !== competition.roundName ||
        current.startedAt !== competition.startedAt ||
        current.finishedAt !== null ||
        !isDeepStrictEqual(current.definitionBinding, competition.definitionBinding)
      )
        throw new Error('The competition changed while retiring the transfer source');
      await this.context.retainCompetitionState(current, {
        transferredSourceLaneIds: [...new Set([...(current.transferredSourceLaneIds ?? []), input.laneId])],
      });
    }
    return bundle;
  }
}
