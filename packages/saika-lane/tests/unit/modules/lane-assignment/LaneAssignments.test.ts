// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@sasakiuri/saika-rules';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LaneAssignments } from '@/main/modules/lane-assignment';
import { StoredLaneAssignment } from '@/main/modules/lane-assignment/infra/StoredLaneAssignment';

import { flushPromises } from '../../../helpers/flushPromises';
import { createMockStorage } from '../../../helpers/mockDependencies';

const COMPETITION_ID = 'b2222222-2222-4222-a222-222222222222';

describe('LaneAssignments', () => {
  let storage: ReturnType<typeof createMockStorage>;
  let assignments: LaneAssignments;

  beforeEach(() => {
    storage = createMockStorage();
    assignments = new LaneAssignments(new StoredLaneAssignment(storage), async () => null);
  });

  it('keeps the original registration for an empty session and marks a later change of entrant', async () => {
    const sessionId = 'original-session';
    const startedAt = new Date('2026-09-01T00:00:00Z');
    const registered = new LaneAssignments(new StoredLaneAssignment(storage), async () => ({
      id: sessionId,
      startedAt,
      empty: true,
    }));
    const first = { id: 'original', startNumber: 1, name: 'Original' },
      second = { id: 'replacement', startNumber: 2, name: 'Replacement' };
    const original = await registered.assign(COMPETITION_ID, first);
    expect(registered.registeredSessionAssignment(COMPETITION_ID, sessionId)).toEqual({
      participantId: first.id,
      assignedAt: original.assignedAt,
      sessionStartedAt: startedAt.toISOString(),
      registeredSessionId: sessionId,
    });
    await registered.assign(COMPETITION_ID, first);
    expect(registered.registeredSessionAssignment(COMPETITION_ID, sessionId)?.assignedAt).toBe(original.assignedAt);
    await registered.assign(COMPETITION_ID, second);
    expect(registered.registeredSessionAssignment(COMPETITION_ID, sessionId)).toBeNull();
  });

  it('writes the assignment and its session registration in one store write under the stored keys', async () => {
    const sessionId = 'session-1';
    const startedAt = new Date('2026-09-01T00:00:00Z');
    const athlete = { startNumber: 4, id: 'athlete-4', name: 'Athlete' };
    const registered = new LaneAssignments(new StoredLaneAssignment(storage), async () => ({
      id: sessionId,
      startedAt,
      empty: true,
    }));

    const assignment = await registered.assign(COMPETITION_ID, athlete);

    expect(storage.set).not.toHaveBeenCalled();
    expect(storage.setMany).toHaveBeenCalledExactlyOnceWith({
      'mqtt.assignment': { competitionId: COMPETITION_ID, athlete, assignedAt: assignment.assignedAt },
      [`mqtt.sourceAssignment:${COMPETITION_ID}:${sessionId}`]: {
        participantId: athlete.id,
        assignedAt: assignment.assignedAt,
        sessionStartedAt: startedAt.toISOString(),
        registeredSessionId: sessionId,
      },
    });
  });

  it('stores an assignment before its publication and resolves only after the publication', async () => {
    const athlete = { startNumber: 5, id: 'athlete-5', name: 'Athlete' };
    let published!: () => void;
    const publish = vi.fn(() => new Promise<void>((resolve) => (published = resolve)));
    assignments.publishWith({ publish });
    let resolved = false;

    const assigning = assignments.assign(COMPETITION_ID, athlete).then((assignment) => {
      resolved = true;
      return assignment;
    });
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    await flushPromises();

    expect(vi.mocked(storage.set).mock.invocationCallOrder[0]).toBeLessThan(publish.mock.invocationCallOrder[0]!);
    expect(resolved).toBe(false);
    published();
    const assignment = await assigning;
    expect(assignment).toEqual({ competitionId: COMPETITION_ID, athlete, assignedAt: expect.any(String) });
    expect(publish).toHaveBeenCalledWith(assignment);
  });

  it('restores the assignment from its canonical transfer JSON and unassigns for null', async () => {
    const athlete = { startNumber: 3, id: 'athlete-3', name: 'Transferred' };

    await assignments.restore(
      COMPETITION_ID,
      canonicalJson({ competitionId: COMPETITION_ID, athlete, assignedAt: '2026-09-01T00:00:00.000Z' }),
    );
    expect(assignments.current(COMPETITION_ID)?.athlete).toEqual(athlete);

    await assignments.restore(COMPETITION_ID, null);
    expect(assignments.current(COMPETITION_ID)).toEqual({
      competitionId: COMPETITION_ID,
      athlete: null,
      assignedAt: null,
    });
    await expect(
      assignments.restore(COMPETITION_ID, canonicalJson({ competitionId: COMPETITION_ID, athlete: { id: 3 } })),
    ).rejects.toThrow();
  });

  it('provides a competition-scoped read-only assignment snapshot', async () => {
    const athlete = { startNumber: 7, id: 'athlete-7', name: 'Assigned Athlete' };
    await assignments.assign(COMPETITION_ID, athlete);

    expect(assignments.current(COMPETITION_ID)).toEqual(
      expect.objectContaining({ competitionId: COMPETITION_ID, athlete }),
    );
    expect(assignments.current('different-competition')).toBeNull();
  });

  it('clears only the matching competition assignment', async () => {
    await assignments.assign(COMPETITION_ID, null);

    assignments.clearStored('different-competition');
    expect(storage.delete).not.toHaveBeenCalled();
    assignments.clearStored(COMPETITION_ID);

    expect(storage.delete).toHaveBeenCalledWith('mqtt.assignment');
  });
});
