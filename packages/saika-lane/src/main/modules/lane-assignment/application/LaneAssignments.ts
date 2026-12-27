// SPDX-License-Identifier: Apache-2.0
import { AthleteSchema, type Athlete } from '@sasakiuri/saika-protocol/LaneAssignment';

import type {
  ILaneAssignmentPublication,
  ILaneAssignmentReader,
  ILaneAssignmentStore,
  LaneAssignmentSnapshot,
} from '../domain/LaneAssignment';
import {
  sourceAssignmentRegistrationUpdate,
  type SessionAtRegistration,
  type SourceAssignmentRegistration,
} from '../domain/SourceAssignmentRegistration';

/** Owns the athlete Director assigned to this Lane and the original entrant registered for each session. */
export class LaneAssignments implements ILaneAssignmentReader {
  private publication: ILaneAssignmentPublication | null = null;

  constructor(
    private readonly store: ILaneAssignmentStore,
    private readonly sessionAtRegistration: (competitionId: string) => Promise<SessionAtRegistration | null>,
  ) {}

  /** Publishes each later assignment after storing it; until then an assignment is only stored. */
  publishWith(publication: ILaneAssignmentPublication): void {
    this.publication = publication;
  }

  current(competitionId?: string): LaneAssignmentSnapshot | null {
    const stored = this.store.read();
    if (!stored || (competitionId && stored.competitionId !== competitionId)) return null;
    return {
      competitionId: stored.competitionId,
      athlete: stored.athlete ? { ...stored.athlete } : null,
      assignedAt: stored.assignedAt,
    };
  }

  registeredSessionAssignment(competitionId: string, sessionId: string): SourceAssignmentRegistration {
    return this.store.readRegistration(competitionId, sessionId);
  }

  /** Stores the assignment with its session registration in one write and resolves after its publication. */
  async assign(
    competitionId: string,
    athlete: Athlete | null,
    assertAllowed?: () => void,
  ): Promise<LaneAssignmentSnapshot> {
    const assignment: LaneAssignmentSnapshot = {
      competitionId,
      athlete,
      assignedAt: athlete ? new Date().toISOString() : null,
    };
    const session = await this.sessionAtRegistration(competitionId);
    // The Lane may have left the competition or entered a transfer during the lookup.
    assertAllowed?.();
    if (!session) {
      this.store.write(assignment);
    } else {
      const registered = this.registeredSessionAssignment(competitionId, session.id);
      const last = this.current(competitionId);
      this.store.write(assignment, {
        id: session.id,
        registration: sourceAssignmentRegistrationUpdate(assignment, last, registered, session),
      });
    }
    await this.publication?.publish(assignment);
    return assignment;
  }

  /** Restores the assignment from its canonical JSON in a reserve transfer bundle; null unassigns the Lane. */
  async restore(competitionId: string, json: string | null): Promise<void> {
    await this.assign(competitionId, json === null ? null : AthleteSchema.parse(JSON.parse(json).athlete));
  }

  /** Forgets the stored assignment if it belongs to the competition. */
  clearStored(competitionId: string): void {
    if (this.store.read()?.competitionId === competitionId) this.store.delete();
  }
}
