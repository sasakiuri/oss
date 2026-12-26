// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Session } from '@/main/modules/session/domain/Session';
import { laneVistaShotContexts } from '@/main/modules/vista/application/LaneVistaProjection';

describe('laneVistaShotContexts', () => {
  it('places each shot at the position it recorded in the requested competition only', () => {
    const session = Session.create(Discipline.airRifle10m())
      .recordShot(null, new Score(104), new Date(), undefined, false, Mode.sighting(), {
        competitionContext: { competitionId: 'final', stageIndex: 0, seriesIndex: 0 },
      })
      .recordShot(null, Score.miss(), new Date(), undefined, false, Mode.match(), {
        competitionContext: { competitionId: 'final', stageIndex: 2, seriesIndex: 8 },
      })
      .recordShot(null, new Score(99), new Date(), undefined, false, Mode.match(), {
        competitionContext: { competitionId: 'other', stageIndex: 1, seriesIndex: 0 },
      })
      .recordShot(null, new Score(99), new Date(), undefined, false, Mode.match());
    const [sighting, credited] = session.allShots;

    expect([...laneVistaShotContexts('final', session)]).toEqual([
      [sighting!.id, { stage: 0, series: 0 }],
      [credited!.id, { stage: 2, series: 8 }],
    ]);
    expect(laneVistaShotContexts('unknown', session).size).toBe(0);
  });
});
