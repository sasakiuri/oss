// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { createGetCompetitionStateHandler } from '@/main/modules/competition/application/handlers/GetCompetitionStateHandler';
import { resolveCompetitionTargetMode } from '@/main/modules/competition/domain/CompetitionTargetModePolicy';
import { LaneInterruptionRecord } from '@/main/modules/competition-interruption/domain/LaneInterruptionRecord';
import { SessionContextCache } from '@/main/modules/connection/infra/SessionContextCache';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Session } from '@/main/modules/session/domain/Session';
import { Shot } from '@/main/modules/session/domain/Shot';
import type { ShotCompetitionContext } from '@/main/modules/session/domain/ShotCompetitionContext';

import { athleteCompetition } from '../../../../helpers/athleteCompetition';
import {
  createMockCompetitionRepository,
  createMockEventBus,
  createMockSessionRepository,
} from '../../../../helpers/mockDependencies';
import { projectVistaTargetMode } from '../../../../helpers/projectVistaTargetMode';

const cases = [
  {
    label: 'observed Sighting without a Lane choice',
    selection: undefined,
    count: 0,
    status: null,
    unlimited: false,
    mode: 'SIGHTING',
    allowed: [true, true],
  },
  {
    label: 'Lane Match choice',
    selection: 'MATCH',
    count: 0,
    status: null,
    unlimited: false,
    mode: 'MATCH',
    allowed: [true, true],
  },
  {
    label: 'first Match cutoff',
    selection: undefined,
    count: 1,
    status: null,
    unlimited: false,
    mode: 'MATCH',
    allowed: [false, true],
  },
  {
    label: 'official sighting overrides Match choice',
    selection: 'MATCH',
    count: 0,
    status: 'SIGHTING',
    unlimited: true,
    mode: 'SIGHTING',
    allowed: [false, false],
  },
  {
    label: 'official sighting overrides cutoff',
    selection: undefined,
    count: 1,
    status: 'SIGHTING',
    unlimited: true,
    mode: 'SIGHTING',
    allowed: [false, false],
  },
  {
    label: 'pending official sighting',
    selection: 'MATCH',
    count: 0,
    status: 'RESUME_PENDING',
    unlimited: true,
    mode: 'SIGHTING',
    allowed: [false, false],
  },
  {
    label: 'pending normal fire restores observations',
    selection: undefined,
    count: 0,
    status: 'RESUME_PENDING',
    unlimited: false,
    mode: 'SIGHTING',
    allowed: [true, true],
  },
  {
    label: 'resumed normal fire restores observations',
    selection: undefined,
    count: 0,
    status: 'RUNNING_MATCH',
    unlimited: false,
    mode: 'SIGHTING',
    allowed: [true, true],
  },
] as const;

describe('one target-mode policy across consumers', () => {
  it('remembers a prior sighting but takes the last observed mode from this competition and series only', () => {
    const state = athleteCompetition();
    const position = {
      competitionId: state.id,
      stageIndex: state.currentStageIndex,
      seriesIndex: state.currentSeriesIndex,
    };
    const current = { ...position, athleteModeObserved: true } as const;
    const shot = (mode: Mode, competitionContext?: ShotCompetitionContext) =>
      Shot.create({
        shotNumber: 1,
        seriesNumber: 1,
        score: new Score(100),
        mode,
        timestamp: new Date(0),
        impactPoint: null,
        innerTen: false,
        competitionContext,
      });
    const ignored = [
      shot(Mode.sighting()),
      shot(Mode.sighting(), position),
      shot(Mode.sighting(), { ...current, competitionId: 'previous' }),
      shot(Mode.sighting(), { ...current, stageIndex: current.stageIndex + 1 }),
      shot(Mode.sighting(), { ...current, seriesIndex: current.seriesIndex + 1 }),
    ];
    const match = shot(Mode.match(), current);
    const sighting = shot(Mode.sighting(), current);
    const request = { ...position, mode: 'MATCH' } as const;
    expect(() => state.selectAthleteTargetMode(request, null, [match, ...ignored])).toThrow(
      expect.objectContaining({ code: 'ATHLETE_SIGHTING_REQUIRED' }),
    );
    const shots = [sighting, match, ...ignored];
    expect(resolveCompetitionTargetMode(state, shots, null)).toMatchObject({
      effective: 'MATCH',
      sightingRequired: false,
      athleteTargetControl: { matchAllowed: true },
    });
    expect(state.selectAthleteTargetMode(request, null, shots).athleteTargetMode).toBe('MATCH');
    expect(resolveCompetitionTargetMode(state, [match, sighting, ...ignored], null).effective).toBe('SIGHTING');
  });

  it('refuses a commanded sighting reset in an active series outside athlete control', () => {
    const state = athleteCompetition().rewindToStage(0);
    const position = {
      competitionId: state.id,
      stageIndex: state.currentStageIndex,
      seriesIndex: state.currentSeriesIndex,
    };
    expect(() => state.resetAthleteTargetToSighting(position)).toThrow(
      expect.objectContaining({ code: 'ATHLETE_TARGET_NOT_CONTROLLED' }),
    );
  });

  it('rejects a stale series before checking its phase for both manual selection and an official reset', () => {
    const state = athleteCompetition().finish();
    const position = {
      competitionId: state.id,
      stageIndex: state.currentStageIndex,
      seriesIndex: state.currentSeriesIndex + 1,
    };
    const stale = expect.objectContaining({ code: 'ATHLETE_TARGET_CONTEXT_CHANGED' });
    expect(() => state.selectAthleteTargetMode({ ...position, mode: 'MATCH' }, null, [])).toThrow(stale);
    expect(() => state.resetAthleteTargetToSighting(position)).toThrow(stale);
    expect(() => state.resetAthleteTargetToSighting({ ...position, seriesIndex: state.currentSeriesIndex })).toThrow(
      expect.objectContaining({ code: 'ATHLETE_TARGET_NOT_ACTIVE' }),
    );
  });

  it.each(cases)('$label', async ({ selection, count, status, unlimited, mode, allowed }) => {
    let state = athleteCompetition();
    if (count) state = state.recordShotInSeries();
    const session = Session.create(Discipline.rifle50m()).recordShot(
      null,
      new Score(100),
      new Date(),
      undefined,
      false,
      Mode.sighting(),
      {
        competitionContext: {
          competitionId: state.id,
          stageIndex: state.currentStageIndex,
          seriesIndex: state.currentSeriesIndex,
          athleteModeObserved: true,
        },
      },
    );
    state = state.withSessionId(session.id);
    if (selection)
      state = state.selectAthleteTargetMode(
        {
          competitionId: state.id,
          stageIndex: state.currentStageIndex,
          seriesIndex: state.currentSeriesIndex,
          mode: selection,
        },
        null,
        session.allShots,
      );
    const interruption = status
      ? LaneInterruptionRecord.create({
          competitionId: state.id,
          interruptionId: 'interruption',
          status,
          pausedAt: new Date(),
          capturedAt: new Date(),
          capturedRemainingSeconds: 600,
          capturedTotalSeconds: 1000,
          unlimitedSightingShots: unlimited,
        })
      : null;
    const domain = resolveCompetitionTargetMode(state, session.allShots, interruption);
    expect(domain.effective).toBe(mode);
    expect(domain.athleteTargetControl).toMatchObject({ sightingAllowed: allowed[0], matchAllowed: allowed[1] });
    const competitions = createMockCompetitionRepository();
    vi.mocked(competitions.findActive).mockResolvedValue(state);
    vi.mocked(competitions.findById).mockResolvedValue(state);
    const sessions = createMockSessionRepository();
    vi.mocked(sessions.findById).mockResolvedValue(session);
    const interruptions = { get: () => interruption };
    const dto = await createGetCompetitionStateHandler(
      competitions,
      sessions,
      interruptions,
    )({ competitionId: state.id });
    expect(dto.athleteTargetControl).toEqual(domain.athleteTargetControl);
    expect(dto.effectiveMode).toBe(mode);
    expect(dto.athleteTargetControl?.officialSighting).toBe(domain.officialSighting);
    expect(projectVistaTargetMode(state, session, interruption)).toBe(mode === 'MATCH' ? 'match' : 'sighting');
    const cache = new SessionContextCache(createMockEventBus());
    await cache.bootstrap(sessions, competitions, interruptions);
    expect(cache.getContext().mode.value).toBe(mode);
  });
});
