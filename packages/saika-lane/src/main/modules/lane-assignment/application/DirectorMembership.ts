// SPDX-License-Identifier: Apache-2.0
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';
import type { DirectorMembershipDto } from '@/shared/ipc/contracts';

import type { LaneAssignmentSnapshot } from '../domain/LaneAssignment';
import { ASSIGNMENT_KEY, MEMBERSHIP_KEY } from '../storedKeys';

/** Owns durable Director membership independently of the transport connection. */
export class DirectorMembership {
  private revision = 0;

  constructor(
    private readonly storage: ILocalStorage,
    private readonly eventBus: IEventBus,
  ) {}

  get snapshot(): DirectorMembershipDto {
    return {
      competitionId: this.storage.get<string | null>(MEMBERSHIP_KEY) ?? null,
      revision: this.revision,
    };
  }

  setCompetitionId(competitionId: string | null): void {
    if (this.snapshot.competitionId === competitionId) return;
    if (competitionId === null) this.storage.delete(MEMBERSHIP_KEY);
    else this.storage.set(MEMBERSHIP_KEY, competitionId);
    this.changed(competitionId);
  }

  /** An explicit leave must not lose the assignment if removing the membership fails. */
  leave(): void {
    const { competitionId } = this.snapshot;
    if (!competitionId) return;
    if (this.storage.get<LaneAssignmentSnapshot | null>(ASSIGNMENT_KEY)?.competitionId !== competitionId) {
      this.setCompetitionId(null);
      return;
    }
    // electron-store can replace both values in one write but deletes individual keys separately.
    this.storage.setMany({ [MEMBERSHIP_KEY]: null, [ASSIGNMENT_KEY]: null });
    this.changed(null);
  }

  private changed(competitionId: string | null): void {
    this.revision += 1;
    this.eventBus.emit({
      type: 'DirectorMembershipChanged',
      timestamp: Date.now(),
      aggregateId: competitionId ?? '',
      competitionId,
      revision: this.revision,
    });
  }
}
