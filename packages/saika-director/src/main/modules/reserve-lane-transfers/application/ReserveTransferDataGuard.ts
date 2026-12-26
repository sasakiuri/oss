// SPDX-License-Identifier: Apache-2.0
import type {
  CompetitionDataOperationContext,
  ICompetitionDataGuard,
} from '@/main/shared-infra/operations/CompetitionDataGuard';

import { isTransferSettled, type IReserveTransferRepository } from '../domain/IReserveTransferRepository';

export class ReserveTransferDataGuard implements ICompetitionDataGuard {
  constructor(private readonly repository: IReserveTransferRepository) {}
  assertAllowed(context: CompetitionDataOperationContext): void {
    const pending = this.repository
      .list(context.competitionId)
      .filter(
        (request) => !context.laneId || [request.sourceLaneId, request.destinationLaneId].includes(context.laneId),
      )
      .filter((request) => !isTransferSettled(this.repository.entries(request.id)));
    if (pending.length)
      throw new Error(
        `Complete or cancel pending reserve transfer ${pending.map((request) => request.id).join(', ')} before clearing competition data`,
      );
  }
}
