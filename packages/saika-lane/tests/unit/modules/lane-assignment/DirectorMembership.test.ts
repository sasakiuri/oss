// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { DirectorMembership } from '@/main/modules/lane-assignment';
import { StoredLaneAssignment } from '@/main/modules/lane-assignment/infra/StoredLaneAssignment';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { createMockStorage } from '../../../helpers/mockDependencies';

it('reads persisted membership before transport startup', () => {
  const storage = createMockStorage();
  storage.set('mqtt.competitionId', 'competition-1');
  const membership = new DirectorMembership(storage, new TypedEventBus());
  expect(membership.snapshot).toEqual({ competitionId: 'competition-1', revision: 0 });
});

describe('durable membership changes', () => {
  it.each(['competition-1', 'competition-2'])(
    'leaves only the joined competition and keeps session registrations with an assignment for %s',
    (competitionId) => {
      const storage = createMockStorage();
      const membership = new DirectorMembership(storage, new TypedEventBus());
      membership.setCompetitionId('competition-1');
      const store = new StoredLaneAssignment(storage);
      const assignment = { competitionId, athlete: null, assignedAt: null };
      store.write(assignment);
      const registration = 'mqtt.sourceAssignment:competition-1:session-1';
      storage.set(registration, { participantId: 'original' });

      membership.leave();
      membership.leave();
      expect(membership.snapshot).toEqual({ competitionId: null, revision: 2 });
      expect(new DirectorMembership(storage, new TypedEventBus()).snapshot.competitionId).toBeNull();
      expect(store.read()).toEqual(competitionId === 'competition-1' ? undefined : assignment);
      expect(storage.get(registration)).toEqual({ participantId: 'original' });
    },
  );

  it.each(['join', 'leave'])('does not emit or revise if %s persistence fails', (operation) => {
    const storage = createMockStorage();
    const eventBus = new TypedEventBus();
    const changed = vi.fn();
    eventBus.on('DirectorMembershipChanged', changed);
    const membership = new DirectorMembership(storage, eventBus);
    if (operation === 'leave') storage.set('mqtt.competitionId', 'competition-1');
    const failingWrite = operation === 'join' ? vi.mocked(storage.set) : vi.mocked(storage.delete);
    failingWrite.mockImplementationOnce(() => {
      throw new Error('storage failed');
    });
    expect(() => membership.setCompetitionId(operation === 'join' ? 'competition-1' : null)).toThrow('storage failed');
    expect(membership.snapshot).toEqual({ competitionId: operation === 'join' ? null : 'competition-1', revision: 0 });
    expect(changed).not.toHaveBeenCalled();
  });
});
