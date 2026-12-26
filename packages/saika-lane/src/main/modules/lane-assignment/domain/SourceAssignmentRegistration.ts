// SPDX-License-Identifier: Apache-2.0
import type { LaneScorePayload } from '@sasakiuri/saika-protocol/LaneScore';

import type { LaneAssignmentSnapshot } from './LaneAssignment';

/**
 * The original entrant of a session, registered when the athlete was assigned while the session was empty. A cleared
 * registration is null; a session that never had one has none (undefined).
 */
export type SourceAssignmentRegistration = LaneScorePayload['sourceAssignment'];

/** The session the assignment is made in. */
export interface SessionAtRegistration {
  id: string;
  startedAt: Date;
  empty: boolean;
}

/**
 * Decides how a new assignment changes the session's registration. An athlete assigned to an empty session without a
 * registration becomes its original entrant. Replacing the registered entrant, or an athlete assigned before the
 * session started, clears the registration (null). Otherwise the registration stays (undefined).
 */
export function sourceAssignmentRegistrationUpdate(
  assignment: LaneAssignmentSnapshot,
  last: LaneAssignmentSnapshot | null,
  registered: SourceAssignmentRegistration,
  session: SessionAtRegistration,
): SourceAssignmentRegistration {
  const { athlete } = assignment;
  const changed =
    last?.athlete &&
    last.athlete.id !== athlete?.id &&
    last.assignedAt &&
    Date.parse(last.assignedAt) <= session.startedAt.getTime();
  if (registered === undefined && !changed && athlete && session.empty) {
    return {
      participantId: athlete.id,
      // An assignment with an athlete always has its assignment time.
      assignedAt: assignment.assignedAt!,
      sessionStartedAt: session.startedAt.toISOString(),
      registeredSessionId: session.id,
    };
  }
  if (changed || (registered && registered.participantId !== athlete?.id)) return null;
  return undefined;
}
