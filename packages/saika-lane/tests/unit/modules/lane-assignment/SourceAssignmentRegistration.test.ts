// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import type { LaneAssignmentSnapshot } from '@/main/modules/lane-assignment';
import { sourceAssignmentRegistrationUpdate } from '@/main/modules/lane-assignment/domain/SourceAssignmentRegistration';

const startedAt = new Date('2026-09-01T00:00:00.000Z');
const session = { id: 'session-1', startedAt, empty: true };

function assigned(athleteId: string | null, assignedAt = '2026-09-01T00:05:00.000Z'): LaneAssignmentSnapshot {
  return {
    competitionId: 'competition-1',
    athlete: athleteId ? { id: athleteId, startNumber: 1, name: athleteId } : null,
    assignedAt: athleteId ? assignedAt : null,
  };
}

function registration(participantId: string) {
  return {
    participantId,
    assignedAt: '2026-08-31T23:00:00.000Z',
    sessionStartedAt: startedAt.toISOString(),
    registeredSessionId: session.id,
  };
}

describe('sourceAssignmentRegistrationUpdate', () => {
  it('registers an athlete assigned to an empty session without a registration', () => {
    expect(sourceAssignmentRegistrationUpdate(assigned('a'), null, undefined, session)).toEqual({
      participantId: 'a',
      assignedAt: '2026-09-01T00:05:00.000Z',
      sessionStartedAt: startedAt.toISOString(),
      registeredSessionId: session.id,
    });
  });

  it('leaves the registration for an unassignment or a session that already has shots', () => {
    expect(sourceAssignmentRegistrationUpdate(assigned(null), null, undefined, session)).toBeUndefined();
    expect(
      sourceAssignmentRegistrationUpdate(assigned('a'), null, undefined, { ...session, empty: false }),
    ).toBeUndefined();
  });

  it('keeps a registration while its entrant stays assigned', () => {
    expect(
      sourceAssignmentRegistrationUpdate(assigned('a'), assigned('a'), registration('a'), session),
    ).toBeUndefined();
    expect(sourceAssignmentRegistrationUpdate(assigned('a'), null, null, session)).toBeUndefined();
  });

  it('clears the registration when the registered entrant is replaced or unassigned', () => {
    expect(sourceAssignmentRegistrationUpdate(assigned('b'), assigned('a'), registration('a'), session)).toBeNull();
    expect(sourceAssignmentRegistrationUpdate(assigned(null), assigned('a'), registration('a'), session)).toBeNull();
  });

  it('clears instead of registering when an athlete assigned by the session start is replaced', () => {
    for (const assignedAt of ['2026-08-31T23:59:00.000Z', startedAt.toISOString()]) {
      expect(
        sourceAssignmentRegistrationUpdate(assigned('b'), assigned('a', assignedAt), undefined, session),
      ).toBeNull();
    }
    expect(
      sourceAssignmentRegistrationUpdate(assigned('b'), assigned('a', '2026-09-01T00:01:00.000Z'), undefined, session),
    ).toMatchObject({ participantId: 'b' });
  });
});
