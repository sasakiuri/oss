// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { AR60 } from '@/main/modules/competition/domain/competitionTypes';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Session } from '@/main/modules/session/domain/Session';
import {
  nextVistaRun,
  unconfirmedVistaArchives,
  type LaneVistaArchive,
} from '@/main/modules/vista/application/LaneVistaArchive';

import { projectVistaSnapshot } from '../../../../helpers/projectVistaSnapshot';

function savedRun(): LaneVistaArchive {
  const session = Session.create(Discipline.airRifle10m());
  const competition = CompetitionState.create('competition', session.id, AR60.config);
  const snapshot = projectVistaSnapshot(competition, session);
  return {
    competitionId: competition.id,
    sessionIds: ['a', 'b', session.id],
    incarnation: 2,
    snapshot: { ...snapshot, generation: 'reset:preserved:run', subjectId: 'run:preserved' },
  };
}

describe('nextVistaRun', () => {
  it('keeps the subject and advances one revision when the saved sessions remain in a different order', () => {
    const previousArchive = savedRun();
    const { snapshot } = previousArchive;
    const next = nextVistaRun({
      id: previousArchive.competitionId,
      previousArchive,
      shotIds: new Set(),
      sessionIds: ['new', ...previousArchive.sessionIds.slice().reverse()],
      epochPrefix: 'reset:preserved:',
      fingerprint: snapshot.definition.fingerprint,
    });
    expect(next).toEqual({
      reset: false,
      generation: snapshot.generation,
      revision: snapshot.revision + 1,
      subjectId: snapshot.subjectId,
      incarnation: previousArchive.incarnation,
    });
  });

  it('starts a new subject when one session disappears even if no shots were recorded', () => {
    const previousArchive = savedRun();
    const next = nextVistaRun({
      id: previousArchive.competitionId,
      previousArchive,
      shotIds: new Set(),
      sessionIds: previousArchive.sessionIds.slice(1),
      epochPrefix: 'reset:preserved:',
      fingerprint: previousArchive.snapshot.definition.fingerprint,
    });
    expect(next.generation).not.toBe(previousArchive.snapshot.generation);
    expect(next.generation).toMatch(/^reset:preserved:/);
    expect(next).toMatchObject({ reset: true, revision: 0, subjectId: `run:${next.generation}`, incarnation: 3 });
  });
});

describe('unconfirmedVistaArchives', () => {
  it('stops an independently running participant clock once, leaving an expired display clock unchanged', () => {
    const archive = savedRun();
    const { snapshot } = archive;
    const clock = {
      generation: 'match',
      revision: 9,
      state: 'expired' as const,
      remainingMs: 0,
      sampledAt: 20,
      label: 'Match',
    };
    const running = { ...clock, state: 'running' as const, remainingMs: 7000, revision: 3 };
    const participant = { ...snapshot.participants[0]!, dataState: 'saved' as const, clock: running };
    const original = { ...archive, snapshot: { ...snapshot, clock, participants: [participant] } };
    const updates = unconfirmedVistaArchives(original);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.snapshot).toMatchObject({
      revision: snapshot.revision + 1,
      clock,
      participants: [{ dataState: 'saved', clock: { ...running, state: 'stopped', revision: 4 } }],
    });
    expect(original.snapshot.participants[0]?.clock.state).toBe('running');
    expect(unconfirmedVistaArchives(updates[0])).toEqual([]);
  });

  it('marks an unconfirmed subject as saved even without any clock', () => {
    const archive = savedRun();
    expect(archive.snapshot.participants[0]?.dataState).toBe('live');
    const [saved] = unconfirmedVistaArchives(archive);
    expect(saved?.snapshot.participants[0]).toMatchObject({ dataState: 'saved', clock: null });
    expect(saved?.snapshot.clock).toBeNull();
    expect(unconfirmedVistaArchives(saved)).toEqual([]);
    expect(unconfirmedVistaArchives(undefined)).toEqual([]);
  });
});
