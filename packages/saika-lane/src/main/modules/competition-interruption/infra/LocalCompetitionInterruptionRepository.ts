// SPDX-License-Identifier: Apache-2.0
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';
import { LANE_INTERRUPTION_STATUSES } from '@/shared/types/LaneInterruptionStatus';

import type { ICompetitionInterruptionRepository } from '../domain/ICompetitionInterruptionRepository';
import { LaneInterruptionRecord, type RestoredInterruption } from '../domain/LaneInterruptionRecord';

type StoredInterruptionRecord = Omit<RestoredInterruption, 'pausedAt' | 'capturedAt' | 'resumeAt' | 'updatedAt'> & {
  pausedAt: string;
  capturedAt: string;
  resumeAt: string | null;
  updatedAt: string;
};

export class LocalCompetitionInterruptionRepository implements ICompetitionInterruptionRepository {
  private static readonly STORAGE_PREFIX = 'competitionInterruption:';

  constructor(private readonly storage: ILocalStorage) {}

  findByCompetitionId(competitionId: string): LaneInterruptionRecord | null {
    const raw = this.storage.get<StoredInterruptionRecord>(this.key(competitionId));
    if (!raw) return null;
    if (!LANE_INTERRUPTION_STATUSES.includes(raw.status)) throw new Error('Stored interruption status is invalid');
    return LaneInterruptionRecord.reconstruct({
      ...raw,
      pausedAt: new Date(raw.pausedAt),
      capturedAt: new Date(raw.capturedAt),
      resumeAt: raw.resumeAt ? new Date(raw.resumeAt) : null,
      updatedAt: new Date(raw.updatedAt),
    });
  }

  save(record: LaneInterruptionRecord): void {
    this.storage.set(this.key(record.competitionId), {
      competitionId: record.competitionId,
      interruptionId: record.interruptionId,
      status: record.status,
      pausedAt: record.pausedAt.toISOString(),
      capturedAt: record.capturedAt.toISOString(),
      capturedRemainingSeconds: record.capturedRemainingSeconds,
      capturedTotalSeconds: record.capturedTotalSeconds,
      resumeAt: record.resumeAt?.toISOString() ?? null,
      authorizedRemainingSeconds: record.authorizedRemainingSeconds,
      unlimitedSightingShots: record.unlimitedSightingShots,
      updatedAt: record.updatedAt.toISOString(),
      restartHold: record.restartHold,
      remainingTimeVerified: record.remainingTimeVerified,
      ...(record.clockContinuityLost && { clockContinuityLost: true }),
    });
  }

  delete(competitionId: string): void {
    this.storage.delete(this.key(competitionId));
  }

  private key(competitionId: string): string {
    return `${LocalCompetitionInterruptionRepository.STORAGE_PREFIX}${competitionId}`;
  }
}
