// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { toCompetitionStateDto } from '@/main/modules/competition/application/toCompetitionStateDto';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Session } from '@/main/modules/session/domain/Session';

import { athleteCompetition } from '../../../../helpers/athleteCompetition';
import { projectVistaTargetMode } from '../../../../helpers/projectVistaSnapshot';

describe('Lane and Vista target mode projection', () => {
  it('shares observed ATHLETE mode, selection, cutoff and override exclusion', () => {
    const state = athleteCompetition();
    const context = {
      competitionId: state.id,
      stageIndex: state.currentStageIndex,
      seriesIndex: state.currentSeriesIndex,
    };
    const session = Session.create(Discipline.rifle50m()).recordShot(
      null,
      new Score(100),
      new Date(),
      undefined,
      false,
      Mode.sighting(),
      {
        competitionContext: { ...context, athleteModeObserved: true },
      },
    );
    expect(toCompetitionStateDto(state, session.allShots).athleteTargetControl?.effective).toBe('SIGHTING');
    expect(projectVistaTargetMode(state, session)).toBe('sighting');
    expect(
      projectVistaTargetMode(
        state.selectAthleteTargetMode(
          {
            competitionId: state.id,
            stageIndex: state.currentStageIndex,
            seriesIndex: state.currentSeriesIndex,
            mode: 'MATCH',
          },
          null,
          session.allShots,
        ),
        session,
      ),
    ).toBe('match');
    expect(projectVistaTargetMode(state.recordShotInSeries(), session)).toBe('match');
    const overrideOnly = Session.create(Discipline.rifle50m()).recordShot(
      null,
      new Score(100),
      new Date(),
      undefined,
      false,
      Mode.sighting(),
      { competitionContext: context },
    );
    expect(toCompetitionStateDto(state, overrideOnly.allShots).athleteTargetControl?.effective).toBe('MATCH');
    expect(projectVistaTargetMode(state, overrideOnly)).toBe('match');
  });
});
