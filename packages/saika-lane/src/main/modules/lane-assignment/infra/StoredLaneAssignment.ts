// SPDX-License-Identifier: Apache-2.0
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';

import type { ILaneAssignmentStore, LaneAssignmentSnapshot } from '../domain/LaneAssignment';
import type { SourceAssignmentRegistration } from '../domain/SourceAssignmentRegistration';
import { ASSIGNMENT_KEY } from '../storedKeys';

const registrationKey = (competitionId: string, sessionId: string) =>
  `mqtt.sourceAssignment:${competitionId}:${sessionId}`;

/** Keeps the assignment and the session registrations in electron-store under their established `mqtt.` keys. */
export class StoredLaneAssignment implements ILaneAssignmentStore {
  constructor(private readonly storage: Pick<ILocalStorage, 'get' | 'set' | 'setMany' | 'delete'>) {}

  read(): LaneAssignmentSnapshot | undefined {
    return this.storage.get<LaneAssignmentSnapshot | null>(ASSIGNMENT_KEY) ?? undefined;
  }

  readRegistration(competitionId: string, sessionId: string): SourceAssignmentRegistration {
    return this.storage.get<SourceAssignmentRegistration>(registrationKey(competitionId, sessionId));
  }

  write(
    assignment: LaneAssignmentSnapshot,
    session?: { id: string; registration: SourceAssignmentRegistration },
  ): void {
    if (!session) {
      this.storage.set(ASSIGNMENT_KEY, assignment);
      return;
    }
    const updates: Record<string, unknown> = { [ASSIGNMENT_KEY]: assignment };
    if (session.registration !== undefined) {
      updates[registrationKey(assignment.competitionId, session.id)] = session.registration;
    }
    this.storage.setMany(updates);
  }

  delete(): void {
    this.storage.delete(ASSIGNMENT_KEY);
  }
}
