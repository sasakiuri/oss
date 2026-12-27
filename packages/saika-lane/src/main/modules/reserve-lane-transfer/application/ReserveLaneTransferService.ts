// SPDX-License-Identifier: Apache-2.0
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import {
  ReserveLaneTransferBundleSchema,
  type ReserveLaneTransferAction,
  type ReserveLaneTransferBundle,
} from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';

import type {
  IReserveLaneTransferControl,
  IReserveLaneTransferJournal,
  IReserveLaneTransferStatePort,
  ReserveLaneTransferEntry,
} from '../domain/ReserveLaneTransfer';

import { planReserveTransfer, reserveTransferDigest } from './ReserveTransferPlan';

export { reserveTransferDigest };

export class ReserveLaneTransferService implements IReserveLaneTransferControl {
  private readonly operations = new SerialQueue();
  constructor(
    private readonly journal: IReserveLaneTransferJournal,
    private readonly state: IReserveLaneTransferStatePort,
    private readonly lane: Pick<LaneIdentity, 'laneId'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  assertMutationAllowed(): void {
    if (this.journal.pending())
      throw new Error('Complete or cancel the pending reserve transfer before changing Lane state');
  }

  execute(competitionId: string, action: ReserveLaneTransferAction): Promise<ReserveLaneTransferBundle> {
    return this.operations.run(() => this.executeNow(competitionId, action));
  }

  private async executeNow(
    competitionId: string,
    action: ReserveLaneTransferAction,
  ): Promise<ReserveLaneTransferBundle> {
    const plan = planReserveTransfer(competitionId, action, this.journal, this.lane);
    switch (plan.operation) {
      case 'REPLAY':
        return plan.bundle;
      case 'PREPARE_SOURCE': {
        this.assertMutationAllowed();
        const content = await this.state.capture(plan.request);
        const bundle = ReserveLaneTransferBundleSchema.parse({ ...content, digest: reserveTransferDigest(content) });
        this.append('SOURCE_PREPARED', bundle);
        return bundle;
      }
      case 'STAGE_TARGET':
        this.assertMutationAllowed();
        await this.state.checkTarget(plan.bundle, false);
        this.append('TARGET_STAGED', plan.bundle);
        break;
      case 'CANCEL_SOURCE':
      case 'CANCEL_TARGET':
        if (plan.operation === 'CANCEL_SOURCE') await this.state.assertSourceCancellable(plan.bundle);
        this.append('CANCELLED', plan.bundle);
        break;
      case 'RETIRE_SOURCE':
        if (!plan.retry) this.append('SOURCE_RETIRING', plan.bundle);
        await this.state.retireSource(plan.bundle, plan.retry);
        this.append('SOURCE_RETIRED', plan.bundle);
        break;
      case 'ACTIVATE_TARGET':
        if (!plan.retry) this.append('TARGET_ACTIVATING', plan.bundle);
        await this.state.checkTarget(plan.bundle, plan.retry);
        await this.state.activateTarget(plan.bundle, plan.retry);
        this.append('TARGET_ACTIVE', plan.bundle);
        break;
    }
    return plan.bundle;
  }

  private append(phase: ReserveLaneTransferEntry['phase'], bundle: ReserveLaneTransferBundle) {
    this.journal.append({
      id: crypto.randomUUID(),
      transferId: bundle.request.id,
      phase,
      bundle,
      recordedAt: this.now().toISOString(),
    });
  }
}
