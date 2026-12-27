// SPDX-License-Identifier: Apache-2.0
import type { Athlete } from '@sasakiuri/saika-protocol/LaneAssignment';
import type { LaneScorePayload } from '@sasakiuri/saika-protocol/LaneScore';

/**
 * The original entrant of a session, registered when the athlete was assigned while the session was empty. A cleared
 * registration is null; a session that never had one has none (undefined).
 */
export type SourceAssignmentRegistration = LaneScorePayload['sourceAssignment'];

/** The athlete Director assigned to this Lane in a competition; a null athlete means the Lane is unassigned. */
export interface LaneAssignmentSnapshot {
  competitionId: string;
  athlete: Athlete | null;
  assignedAt: string | null;
}

/** Reads the Lane assignment and the entrant registered for each session. */
export interface ILaneAssignmentReader {
  /** A copy of the stored assignment; null when none is stored or it belongs to another competition. */
  current(competitionId?: string): LaneAssignmentSnapshot | null;
  registeredSessionAssignment(competitionId: string, sessionId: string): SourceAssignmentRegistration;
}

/** Publishes an assignment after it is stored. */
export interface ILaneAssignmentPublication {
  publish(assignment: LaneAssignmentSnapshot): Promise<void>;
}

/** Durable storage of the assignment and the session registrations. */
export interface ILaneAssignmentStore {
  read(): LaneAssignmentSnapshot | undefined;
  readRegistration(competitionId: string, sessionId: string): SourceAssignmentRegistration;
  /**
   * Writes the assignment, or the assignment and its session's registration in one write. An undefined registration
   * leaves the session's registration as it is.
   */
  write(assignment: LaneAssignmentSnapshot, session?: { id: string; registration: SourceAssignmentRegistration }): void;
  delete(): void;
}
