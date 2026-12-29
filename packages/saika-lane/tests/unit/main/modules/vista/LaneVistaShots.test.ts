// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Session } from '@/main/modules/session/domain/Session';
import { projectLaneVistaShots } from '@/main/modules/vista/application/LaneVistaShots';

describe('Vista scores from session history', () => {
  it('numbers across sessions and accumulates only placed match scores in each series', () => {
    const practice = Session.create(Discipline.airRifle10m()).recordShot(
      null,
      new Score(95),
      new Date(),
      undefined,
      false,
      Mode.sighting(),
    );
    const match = Session.create(Discipline.airRifle10m())
      .recordShot(null, new Score(102), new Date(), undefined, false, Mode.match())
      .recordShot(null, new Score(104), new Date(), undefined, false, Mode.match())
      .recordShot(null, new Score(100), new Date(), undefined, false, Mode.match());
    const contexts = new Map(match.allShots.map((shot) => [shot.id, { stage: 1, series: 0 }]));
    const history = [
      {
        session: practice,
        stage: 0,
        shotContexts: new Map([[practice.allShots[0]!.id, { stage: 0, series: 0 }]]),
        shootOffSeries: new Map<string, number>(),
      },
      { session: match, stage: 1, shotContexts: contexts, shootOffSeries: new Map([[match.allShots[2]!.id, 2]]) },
    ];
    const summary = projectLaneVistaShots(history, true);
    expect(summary).toMatchObject({
      shotCount: 2,
      total: 20.6,
      historyComplete: true,
      series: [{ stage: 1, index: 0, total: 20.6 }],
      shots: [
        { sequence: 1, mode: 'sighting', recorded: false },
        { sequence: 2, mode: 'match', recorded: true },
        { sequence: 3, mode: 'match', recorded: true },
        { sequence: 4, mode: 'shoot-off', recorded: true, series: 2 },
      ],
    });
    expect(projectLaneVistaShots(history, false)).toEqual({ ...summary, historyComplete: false });
    contexts.delete(match.allShots[0]!.id);
    expect(projectLaneVistaShots(history, true)).toMatchObject({
      shotCount: 2,
      total: 20.6,
      historyComplete: false,
      series: [{ stage: 1, index: 0, total: null }],
    });
  });
});
