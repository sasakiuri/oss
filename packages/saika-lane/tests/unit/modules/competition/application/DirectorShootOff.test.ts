// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import type { WaitForDirectorStart } from '@/main/modules/competition/application/DirectorProgression';
import { DirectorShootOff } from '@/main/modules/competition/application/DirectorShootOff';
import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { RoundConfig } from '@/main/modules/competition/domain/CompetitionTypeDefinition';
import { BR60S, P25_FINAL, RFPM_FINAL } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { Timer } from '@/main/modules/competition/domain/Timer';
import type { CompetitionShootOffWindow, ICompetitionShootOffControl } from '@/main/modules/competition-shoot-off';
import type { ITimedTargetControl } from '@/main/modules/timed-target';

import { buildCompetitionState } from '../../../../helpers/factories';
import { createSafetyLatch } from '../../../../helpers/mockDependencies';

const LANE_ID = 'a1111111-1111-4111-a111-111111111111';
const COMPETITION_ID = 'b2222222-2222-4222-a222-222222222222';
const COMMAND_ID = 'c3333333-3333-4333-a333-333333333333';
const OTHER_LANE_ID = 'e5555555-5555-4555-a555-555555555555';
const RUN_ID = 'f6666666-6666-4666-a666-666666666666';
const SESSION_ID = 'd4444444-4444-4444-a444-444444444444';
const SHOOT_OFF_PROGRAM_ID = 'P25_FINAL_SHOOT_OFF_RAPID_3_7';

type StartShootOff = Parameters<DirectorShootOff['start']>[1];

function competitionAt(
  phase: CompetitionState['phase'],
  currentStageIndex: number,
  currentSeriesIndex: number,
  config: RoundConfig,
): CompetitionState {
  return buildCompetitionState({
    id: COMPETITION_ID,
    sessionId: SESSION_ID,
    config,
    phase,
    currentStageIndex,
    currentSeriesIndex,
  });
}

/** The round with no target scoring profile on the round or any stage. */
function withoutTargetProfiles(config: RoundConfig): RoundConfig {
  return {
    ...config,
    targetProfileId: undefined,
    stages: config.stages.map((stage) => ({ ...stage, targetProfileId: undefined })),
  };
}

/** A shoot-off with a generic window, after the first Final series of a beam rifle round. */
function windowShootOff(overrides: Partial<StartShootOff> = {}): StartShootOff {
  return {
    commandId: COMMAND_ID,
    runId: RUN_ID,
    iteration: 1,
    timerStartAt: new Date().toISOString(),
    timerDurationSeconds: 50,
    shotsPerLane: 1,
    targetLaneIds: [LANE_ID, OTHER_LANE_ID],
    ...overrides,
  };
}

/** A shoot-off on the round's timed-target SHOOT_OFF program. */
function timedShootOff(overrides: Partial<StartShootOff> = {}): StartShootOff {
  return {
    commandId: COMMAND_ID,
    runId: RUN_ID,
    iteration: 1,
    timerStartAt: new Date(Date.now() + 5_000).toISOString(),
    shotsPerLane: 5,
    targetLaneIds: [LANE_ID, OTHER_LANE_ID],
    timedTarget: { programId: SHOOT_OFF_PROGRAM_ID, participantExecution: 'SIMULTANEOUS' },
    ...overrides,
  };
}

describe('DirectorShootOff', () => {
  let competitionState: CompetitionState;
  let competitionRepository: Pick<ICompetitionRepository, 'findById'>;
  let shootOffControl: Pick<ICompetitionShootOffControl, 'open' | 'close' | 'getState'>;
  let timedTargetControl: Pick<ITimedTargetControl, 'start' | 'cancel' | 'getState'>;
  let latch: ReturnType<typeof createSafetyLatch>;
  let waitUntil: Mock<WaitForDirectorStart>;
  let shootOff: DirectorShootOff;

  beforeEach(() => {
    competitionState = competitionAt('SERIES_COMPLETE', 0, 0, { ...BR60S.config, name: 'Final' });
    competitionRepository = { findById: vi.fn(async () => competitionState) };
    shootOffControl = {
      open: vi.fn((input) => ({ ...input, status: 'OPEN' as const, recordedShotIds: [] })),
      close: vi.fn(),
      getState: vi.fn().mockReturnValue(null),
    };
    timedTargetControl = {
      start: vi.fn().mockReturnValue({ sequenceId: COMMAND_ID }),
      cancel: vi.fn().mockReturnValue({}),
      getState: vi.fn().mockReturnValue(null),
    };
    latch = createSafetyLatch();
    waitUntil = vi.fn(async () => () => undefined);
    shootOff = new DirectorShootOff({
      competitionRepository,
      shootOffControl,
      timedTargetControl,
      safetyStopControl: latch.control,
      laneIdentity: { laneId: () => LANE_ID },
    });
  });

  function raiseSafetyStopDuringLookup() {
    vi.mocked(competitionRepository.findById).mockImplementation(async () => {
      latch.raise();
      return competitionState;
    });
  }

  describe('start() with a generic window', () => {
    it('opens and closes one targeted tie-break window', async () => {
      const command = windowShootOff();

      await shootOff.start(COMPETITION_ID, command, waitUntil);

      expect(waitUntil).toHaveBeenCalledWith(command.timerStartAt);
      expect(shootOffControl.open).toHaveBeenCalledWith({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 1,
        timerStartAt: command.timerStartAt,
        timerDurationSeconds: 50,
        shotsPerLane: 1,
      });

      shootOff.stop(COMPETITION_ID, { runId: RUN_ID, iteration: 1 });

      expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, RUN_ID, 1);
    });

    it('does not open a window when safety STOP activates during the competition lookup', async () => {
      raiseSafetyStopDuringLookup();

      await expect(shootOff.start(COMPETITION_ID, windowShootOff(), waitUntil)).rejects.toThrow('Safety stop');

      expect(shootOffControl.open).not.toHaveBeenCalled();
    });

    it('does not open a window when safety STOP activates during the wait', async () => {
      waitUntil.mockImplementation(async () => {
        latch.raise();
        return () => undefined;
      });

      await expect(shootOff.start(COMPETITION_ID, windowShootOff(), waitUntil)).rejects.toThrow(
        'Safety stop stop-1 is active; start-shoot-off is blocked',
      );

      expect(shootOffControl.open).not.toHaveBeenCalled();
    });

    it.each([
      ['finished', () => competitionState.finish()],
      ['changed sessions', () => competitionState.withSessionId(RUN_ID)],
      ['changed series', () => competitionAt('SERIES_COMPLETE', 0, 1, { ...BR60S.config, name: 'Final' })],
      ['changed stages', () => competitionAt('SERIES_COMPLETE', 1, 0, { ...BR60S.config, name: 'Final' })],
      ['left the Final', () => competitionAt('SERIES_COMPLETE', 0, 0, BR60S.config)],
    ] as const)('rejects the pending window when the competition has %s', async (_, change) => {
      waitUntil.mockImplementation(async () => {
        competitionState = change();
        return () => undefined;
      });

      await expect(shootOff.start(COMPETITION_ID, windowShootOff(), waitUntil)).rejects.toMatchObject({
        code: 'INVALID_PHASE_TRANSITION',
      });

      expect(competitionRepository.findById).toHaveBeenCalledTimes(2);
      expect(shootOffControl.open).not.toHaveBeenCalled();
    });

    it('rechecks the wait guard after the last competition lookup', async () => {
      let joined = true;
      waitUntil.mockImplementation(async () => {
        vi.mocked(competitionRepository.findById).mockImplementationOnce(async () => {
          joined = false;
          return competitionState;
        });
        return () => {
          if (!joined) throw new Error('Left the competition');
        };
      });

      await expect(shootOff.start(COMPETITION_ID, windowShootOff(), waitUntil)).rejects.toThrow('Left the competition');
      expect(shootOffControl.open).not.toHaveBeenCalled();
    });

    it.each([
      { round: 'a Qualification', config: BR60S.config, phase: 'SERIES_COMPLETE' },
      { round: 'a running Final series', config: { ...BR60S.config, name: 'Final' }, phase: 'ACTIVE' },
    ] as const)('rejects a shoot-off in $round', async ({ config, phase }) => {
      competitionState = competitionAt(phase, 0, 0, config);

      await expect(shootOff.start(COMPETITION_ID, windowShootOff(), waitUntil)).rejects.toMatchObject({
        code: 'INVALID_PHASE_TRANSITION',
        message: `Invalid phase transition: start-shoot-off requires a completed Final series; current state is ${phase} at 0:0`,
      });

      expect(waitUntil).not.toHaveBeenCalled();
      expect(shootOffControl.open).not.toHaveBeenCalled();
    });
  });

  describe('start() with a timed-target program', () => {
    const complete: CompetitionShootOffWindow = {
      competitionId: COMPETITION_ID,
      runId: RUN_ID,
      iteration: 1,
      timerStartAt: '2026-09-02T03:00:00.000Z',
      timerDurationSeconds: 71,
      timedTargetProgramId: SHOOT_OFF_PROGRAM_ID,
      shotsPerLane: 5,
      recordedShotIds: ['1', '2', '3', '4', '5'],
      status: 'COMPLETE',
    };

    beforeEach(() => {
      competitionState = competitionAt('SERIES_COMPLETE', 1, 0, P25_FINAL.config);
    });

    it('does not arm the target again when a Director retry reaches a Lane that finished the round', async () => {
      vi.mocked(shootOffControl.getState).mockReturnValue(complete);
      await shootOff.start(COMPETITION_ID, timedShootOff(), waitUntil);
      expect(timedTargetControl.start).not.toHaveBeenCalled();
      expect(shootOffControl.open).not.toHaveBeenCalled();
    });

    it.each([{ shotsPerLane: 3 }, { timedTargetProgramId: 'OTHER' }])(
      'rejects an incompatible partial retry before arming the target (%o)',
      async (changes) => {
        vi.mocked(shootOffControl.getState).mockReturnValue({
          ...complete,
          status: 'OPEN',
          recordedShotIds: ['1'],
          ...changes,
        });
        await expect(shootOff.start(COMPETITION_ID, timedShootOff(), waitUntil)).rejects.toThrow('Cannot change');
        expect(timedTargetControl.start).not.toHaveBeenCalled();
        expect(shootOffControl.open).not.toHaveBeenCalled();
      },
    );

    it.each([
      { competitionId: 'other' },
      { runId: 'other' },
      { iteration: 2 },
      { status: 'OPEN', recordedShotIds: ['1'] },
    ] as const)('permits a different round or compatible partial retry (%o)', async (changes) => {
      vi.mocked(shootOffControl.getState).mockReturnValue({ ...complete, ...changes });
      await shootOff.start(COMPETITION_ID, timedShootOff(), waitUntil);
      expect(timedTargetControl.start).toHaveBeenCalledOnce();
      expect(shootOffControl.open).toHaveBeenCalledOnce();
    });

    it('arms one simultaneous RulePack sequence and an independent five-shot shoot-off window', async () => {
      competitionState = CompetitionState.reconstruct({
        id: COMPETITION_ID,
        sessionId: SESSION_ID,
        config: P25_FINAL.config,
        phase: 'SERIES_COMPLETE',
        currentStageIndex: 1,
        currentSeriesIndex: 0,
        seriesShotCount: 5,
        timer: Timer.create(0),
        startedAt: Date.now(),
        finishedAt: null,
      });
      const loadAt = new Date(Date.now() + 5_000).toISOString();

      await shootOff.start(COMPETITION_ID, timedShootOff({ timerStartAt: loadAt }), waitUntil);

      expect(waitUntil).not.toHaveBeenCalled();
      expect(timedTargetControl.start).toHaveBeenCalledWith(
        expect.objectContaining({
          sequenceId: COMMAND_ID,
          program: expect.objectContaining({ id: SHOOT_OFF_PROGRAM_ID, purpose: 'SHOOT_OFF' }),
          stageIndex: 1,
          seriesIndex: 0,
          targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_DECIMAL_2026',
          loadAt: new Date(loadAt),
        }),
      );
      expect(shootOffControl.open).toHaveBeenCalledWith({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 1,
        timerStartAt: loadAt,
        timerDurationSeconds: 71,
        shotsPerLane: 5,
        timedTargetProgramId: SHOOT_OFF_PROGRAM_ID,
      });
    });

    it.each([
      ['SEQUENTIAL', [OTHER_LANE_ID, LANE_ID], 41_300],
      ['SEQUENTIAL', [OTHER_LANE_ID, 'e6666666-6666-4666-a666-666666666666', LANE_ID], 82_600],
      ['SIMULTANEOUS', [OTHER_LANE_ID, LANE_ID], 0],
    ] as const)(
      'starts a %s RFPM shoot-off Lane at its ordered slot (%#)',
      async (participantExecution, lanes, offset) => {
        competitionState = CompetitionState.reconstruct({
          id: COMPETITION_ID,
          sessionId: SESSION_ID,
          config: RFPM_FINAL.config,
          phase: 'SERIES_COMPLETE',
          currentStageIndex: 1,
          currentSeriesIndex: 5,
          seriesShotCount: 5,
          timer: Timer.create(0),
          startedAt: Date.now(),
          finishedAt: null,
        });
        const firstLoadAt = new Date(Date.now() + 5_000);

        await shootOff.start(
          COMPETITION_ID,
          timedShootOff({
            timerStartAt: firstLoadAt.toISOString(),
            targetLaneIds: [...lanes],
            timedTarget: { programId: 'RFPM_FINAL_SHOOT_OFF_4', participantExecution },
          }),
          waitUntil,
        );

        const expectedLoadAt = new Date(firstLoadAt.getTime() + offset);
        expect(timedTargetControl.start).toHaveBeenCalledWith(expect.objectContaining({ loadAt: expectedLoadAt }));
        expect(shootOffControl.open).toHaveBeenCalledWith(
          expect.objectContaining({ timerStartAt: expectedLoadAt.toISOString(), timerDurationSeconds: 32 }),
        );
      },
    );

    it.each(['P25_FINAL_MATCH_RAPID_3_7', 'P25_FINAL_UNKNOWN'])(
      'rejects program %s, which the round has not for shoot-offs',
      async (programId) => {
        await expect(
          shootOff.start(
            COMPETITION_ID,
            timedShootOff({ timedTarget: { programId, participantExecution: 'SIMULTANEOUS' } }),
            waitUntil,
          ),
        ).rejects.toThrow(new Error(`Shoot-off timed target program ${programId} is unavailable`));

        expect(timedTargetControl.start).not.toHaveBeenCalled();
        expect(shootOffControl.open).not.toHaveBeenCalled();
      },
    );

    it('rejects a shoot-off whose shots per Lane differ from the program', async () => {
      await expect(shootOff.start(COMPETITION_ID, timedShootOff({ shotsPerLane: 4 }), waitUntil)).rejects.toThrow(
        new Error(`Shoot-off timed target program ${SHOOT_OFF_PROGRAM_ID} requires 5 shots`),
      );

      expect(timedTargetControl.start).not.toHaveBeenCalled();
    });

    it('rejects a Lane that the shoot-off does not list', async () => {
      // Unreachable through MQTT, where a Lane missing from targetLaneIds skips the command.
      await expect(
        shootOff.start(COMPETITION_ID, timedShootOff({ targetLaneIds: [OTHER_LANE_ID] }), waitUntil),
      ).rejects.toThrow(new Error(`Lane ${LANE_ID} has no shoot-off schedule`));

      expect(timedTargetControl.start).not.toHaveBeenCalled();
    });

    it('rejects a timed shoot-off without a target scoring profile', async () => {
      competitionState = competitionAt('SERIES_COMPLETE', 1, 0, withoutTargetProfiles(P25_FINAL.config));

      await expect(shootOff.start(COMPETITION_ID, timedShootOff(), waitUntil)).rejects.toThrow(
        new Error('Timed target Final stage has no target scoring profile'),
      );

      expect(timedTargetControl.start).not.toHaveBeenCalled();
    });

    it('does not arm the sequence when safety STOP activates during the competition lookup', async () => {
      raiseSafetyStopDuringLookup();

      await expect(shootOff.start(COMPETITION_ID, timedShootOff(), waitUntil)).rejects.toThrow(
        new Error('Safety stop stop-1 is active; start-shoot-off is blocked'),
      );

      expect(timedTargetControl.start).not.toHaveBeenCalled();
      expect(shootOffControl.open).not.toHaveBeenCalled();
    });

    it('cancels the armed sequence when safety STOP activates before the window opens', async () => {
      vi.mocked(timedTargetControl.start).mockImplementation(() => {
        latch.raise();
        return { sequenceId: COMMAND_ID } as ReturnType<ITimedTargetControl['start']>;
      });

      await expect(shootOff.start(COMPETITION_ID, timedShootOff(), waitUntil)).rejects.toThrow(
        new Error('Safety stop stop-1 is active; start-shoot-off is blocked'),
      );

      expect(shootOffControl.open).not.toHaveBeenCalled();
      expect(timedTargetControl.cancel).toHaveBeenCalledWith({
        sequenceId: COMMAND_ID,
        reason: 'Shoot-off acquisition window could not be opened',
      });
    });

    it('cancels the armed sequence when the window does not open', async () => {
      vi.mocked(shootOffControl.open).mockReturnValueOnce({
        status: 'CLOSED',
      } as unknown as ReturnType<ICompetitionShootOffControl['open']>);

      await expect(shootOff.start(COMPETITION_ID, timedShootOff(), waitUntil)).rejects.toThrow(
        new Error('Unexpected shoot-off window state: CLOSED'),
      );

      expect(timedTargetControl.cancel).toHaveBeenCalledWith({
        sequenceId: COMMAND_ID,
        reason: 'Shoot-off acquisition window could not be opened',
      });
    });
  });

  describe('stop()', () => {
    it('cancels an unfinished shoot-off target sequence when STOP closes acquisition', () => {
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: '07777777-7777-4777-a777-777777777777',
        purpose: 'SHOOT_OFF',
        phase: 'FIRING',
      } as ReturnType<ITimedTargetControl['getState']>);

      shootOff.stop(COMPETITION_ID, { runId: RUN_ID, iteration: 1 });

      expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, RUN_ID, 1);
      expect(timedTargetControl.getState).toHaveBeenCalledWith(COMPETITION_ID);
      expect(timedTargetControl.cancel).toHaveBeenCalledWith({
        sequenceId: '07777777-7777-4777-a777-777777777777',
        reason: 'Shoot-off firing was closed by the Director',
      });
    });

    it.each([
      { purpose: 'MATCH', phase: 'FIRING' },
      { purpose: 'SHOOT_OFF', phase: 'COMPLETE' },
    ])('leaves a $purpose sequence in $phase alone when STOP closes the shoot-off', ({ purpose, phase }) => {
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: '07777777-7777-4777-a777-777777777777',
        purpose,
        phase,
      } as ReturnType<ITimedTargetControl['getState']>);

      shootOff.stop(COMPETITION_ID, { runId: RUN_ID, iteration: 1 });

      expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, RUN_ID, 1);
      expect(timedTargetControl.cancel).not.toHaveBeenCalled();
    });
  });
});
