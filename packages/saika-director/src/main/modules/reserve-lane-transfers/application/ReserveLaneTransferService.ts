// SPDX-License-Identifier: MIT
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import { canonicalJson } from '@sasakiuri/saika-rules';

import {
  ReserveLaneTransferBundleSchema,
  type ReserveLaneTransferAction,
  type ReserveLaneTransferBundle,
  type ReserveLaneTransferRequest,
} from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

import {
  isTransferSettled,
  type IReserveTransferRepository,
  type TransferRecord,
  type BundleOperation,
  type ResumeOperation,
} from '../domain/IReserveTransferRepository';
import type { IReserveTransferTransport, ReserveTransferGrant } from '../domain/IReserveTransferTransport';

/** A durable sequence of independently acknowledged operations, never a distributed transaction. */
export class ReserveLaneTransferService {
  private readonly queue = new SerialQueue();
  constructor(
    private readonly repository: IReserveTransferRepository,
    private readonly transport: IReserveTransferTransport,
  ) {}
  workspace(competitionId: string) {
    return this.repository
      .list(competitionId)
      .map((request) => ({ request, entries: this.repository.entries(request.id), bundle: this.bundle(request.id) }));
  }
  prepare(request: ReserveLaneTransferRequest) {
    return this.serialize(async () => {
      if (
        request.sourceLaneId === request.destinationLaneId ||
        !request.officialName.trim() ||
        !request.statement.trim()
      )
        throw new Error('Distinct Lanes, official identity and a transfer reason are required');
      this.requireNotCancelled(request.id);
      const existing = this.repository.find(request.id);
      if (existing && canonicalJson(existing) !== canonicalJson(request))
        throw new Error('Transfer ID is bound to other instructions');
      const conflicting = this.repository
        .list(request.competitionId)
        .find(
          (other) =>
            other.id !== request.id &&
            [other.sourceLaneId, other.destinationLaneId].some(
              (laneId) => laneId === request.sourceLaneId || laneId === request.destinationLaneId,
            ) &&
            !isTransferSettled(this.repository.entries(other.id)),
        );
      if (conflicting) throw new Error(`Complete pending transfer ${conflicting.id} before reusing either Lane`);
      if (!existing) this.repository.create(request);
      const saved = this.bundle(request.id);
      if (saved) return saved;
      const bundle = await this.step(request.id, 'SOURCE_PREPARED', () =>
        this.transport.transfer({
          competitionId: request.competitionId,
          laneId: request.sourceLaneId,
          transfer: { operation: 'PREPARE_SOURCE', request },
        }),
      );
      return ReserveLaneTransferBundleSchema.parse(bundle);
    });
  }
  complete(input: { id: string; expectedDigest: string; confirmed: true }) {
    return this.serialize(async () => {
      const bundle = this.requireBundle(input.id);
      if (input.confirmed !== true || bundle.digest !== input.expectedDigest)
        throw new Error('Confirm the prepared snapshot before transfer');
      const request = bundle.request;
      const send = (laneId: string, transfer: ReserveLaneTransferAction) =>
        this.transport.transfer({ competitionId: request.competitionId, laneId, transfer });
      await this.step(request.id, 'TARGET_STAGED', () =>
        send(request.destinationLaneId, { operation: 'STAGE_TARGET', bundle }),
      );
      await this.step(request.id, 'SOURCE_RETIRED', () =>
        send(request.sourceLaneId, { operation: 'RETIRE_SOURCE', id: request.id, digest: bundle.digest }),
      );
      await this.step(request.id, 'TARGET_ACTIVE', () =>
        send(request.destinationLaneId, {
          operation: 'ACTIVATE_TARGET',
          id: request.id,
          digest: bundle.digest,
          sourceRetired: true,
        }),
      );
      return bundle;
    });
  }
  resume(grant: ReserveTransferGrant) {
    return this.serialize(async () => {
      const bundle = this.requireBundle(grant.transferId);
      this.requireCompleted(bundle.request.id);
      if (
        !grant.officialName.trim() ||
        !grant.statement.trim() ||
        !Number.isInteger(grant.remainingSeconds) ||
        grant.remainingSeconds <= 0
      )
        throw new Error('Record a valid official resume grant');
      const saved = this.repository.entries(grant.transferId).find((entry) => entry.operation === 'RESUME_AUTHORIZED');
      if (saved && canonicalJson(saved.detail) !== canonicalJson(grant))
        throw new Error('Retry the recorded resume grant without changing it');
      if (!saved) this.append(grant.transferId, { operation: 'RESUME_AUTHORIZED', detail: grant });
      await this.step(grant.transferId, 'RESUMED', () =>
        this.transport.resume({
          competitionId: bundle.request.competitionId,
          laneId: bundle.request.destinationLaneId,
          transferId: grant.transferId,
          grant,
        }),
      );
    });
  }
  resumeMatch(id: string) {
    return this.serialize(async () => {
      const bundle = this.requireBundle(id);
      if (!this.repository.entries(id).some((entry) => entry.operation === 'RESUMED'))
        throw new Error('Apply the saved resume grant first');
      await this.step(id, 'MATCH_RESUMED', () =>
        this.transport.resumeMatch({
          competitionId: bundle.request.competitionId,
          laneId: bundle.request.destinationLaneId,
          transferId: id,
        }),
      );
    });
  }
  cancel(input: { id: string; officialName: string; statement: string }) {
    return this.serialize(async () => {
      if (!this.repository.find(input.id) || !input.officialName.trim() || !input.statement.trim())
        throw new Error('An existing transfer, official and reason are required');
      const entries = this.repository.entries(input.id);
      if (entries.some((entry) => entry.operation === 'SOURCE_RETIRED'))
        throw new Error('Source retirement already completed; complete or retry this transfer');
      const bundle = this.bundle(input.id);
      if (bundle) {
        await this.step(input.id, 'SOURCE_CANCELLED', () =>
          this.transport.transfer({
            competitionId: bundle.request.competitionId,
            laneId: bundle.request.sourceLaneId,
            transfer: { operation: 'CANCEL_SOURCE', id: input.id, digest: bundle.digest },
          }),
        );
        const targetContacted = entries.some(
          (entry) =>
            entry.operation === 'TARGET_STAGED' ||
            (entry.operation === 'ATTEMPTED' &&
              entry.detail !== null &&
              typeof entry.detail === 'object' &&
              'operation' in entry.detail &&
              entry.detail.operation === 'TARGET_STAGED'),
        );
        if (targetContacted)
          await this.step(input.id, 'TARGET_CANCELLED', () =>
            this.transport.transfer({
              competitionId: bundle.request.competitionId,
              laneId: bundle.request.destinationLaneId,
              transfer: { operation: 'CANCEL_TARGET', bundle },
            }),
          );
      }
      if (!entries.some((entry) => entry.operation === 'CANCELLED'))
        this.append(input.id, { operation: 'CANCELLED', detail: input });
    });
  }
  private bundle(id: string): ReserveLaneTransferBundle | null {
    const entry = this.repository.entries(id).find((candidate) => candidate.operation === 'SOURCE_PREPARED');
    return entry ? ReserveLaneTransferBundleSchema.parse(entry.detail) : null;
  }
  private requireNotCancelled(id: string) {
    if (this.repository.entries(id).some((entry) => ['CANCELLED', 'SOURCE_CANCELLED'].includes(entry.operation)))
      throw new Error('This transfer was cancelled; prepare a new transfer');
  }
  private requireBundle(id: string) {
    this.requireNotCancelled(id);
    const bundle = this.bundle(id);
    if (!bundle) throw new Error('Prepare the source snapshot first');
    return bundle;
  }
  private requireCompleted(id: string) {
    if (!this.repository.entries(id).some((entry) => entry.operation === 'TARGET_ACTIVE'))
      throw new Error('Complete the state transfer before resume');
  }
  private append(id: string, record: TransferRecord) {
    this.repository.append({
      id: crypto.randomUUID(),
      transferId: id,
      ...record,
      recordedAt: new Date().toISOString(),
    });
  }

  private async step(
    id: string,
    ...[operation, action]:
      | [BundleOperation, () => Promise<ReserveLaneTransferBundle>]
      | { [O in ResumeOperation]: [O, () => Promise<void>] }[ResumeOperation]
  ): Promise<unknown> {
    const saved = this.repository.entries(id).find((entry) => entry.operation === operation);
    if (saved) return saved.detail;
    this.append(id, { operation: 'ATTEMPTED', detail: { operation } });
    try {
      if (operation === 'RESUMED' || operation === 'MATCH_RESUMED') {
        await action();
        this.append(id, { operation, detail: null });
        return;
      }
      const detail = await action();
      this.append(id, { operation, detail });
      return detail;
    } catch (error) {
      this.append(id, {
        operation: 'FAILED',
        detail: { operation, reason: error instanceof Error ? error.message : String(error) },
      });
      throw error;
    }
  }
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    return this.queue.run(action);
  }
}
