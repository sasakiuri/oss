// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { AR60 } from '@/main/modules/competition/domain/competitionTypes';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Session } from '@/main/modules/session/domain/Session';
import { nextVistaRun, type LaneVistaArchive } from '@/main/modules/vista/application/LaneVistaArchive';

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
