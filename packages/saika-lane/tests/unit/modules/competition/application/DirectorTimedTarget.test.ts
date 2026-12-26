// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DirectorTimedTarget } from '@/main/modules/competition/application/DirectorTimedTarget';
import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { RoundConfig } from '@/main/modules/competition/domain/CompetitionTypeDefinition';
import { P25 } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ITimedTargetControl } from '@/main/modules/timed-target';

import { buildCompetitionState } from '../../../../helpers/factories';
import { createSafetyLatch } from '../../../../helpers/mockDependencies';

const COMPETITION_ID = 'b2222222-2222-4222-a222-222222222222';
const COMMAND_ID = 'c3333333-3333-4333-a333-333333333333';
const SESSION_ID = 'd4444444-4444-4444-a444-444444444444';
const SEQUENCE_ID = '07777777-7777-4777-a777-777777777777';

type StartTimedTarget = Parameters<DirectorTimedTarget['start']>[1];

function competitionAt(phase: CompetitionState['phase'], config: RoundConfig = P25.config): CompetitionState {
  return buildCompetitionState({
    id: COMPETITION_ID,
    sessionId: SESSION_ID,
    config,
    phase,
    currentStageIndex: 1,
    currentSeriesIndex: 0,
  });
}

function startCommand(overrides: Partial<StartTimedTarget> = {}): StartTimedTarget {
  return {
    commandId: COMMAND_ID,
    programId: 'P25_MATCH_PRECISION_240',
    purpose: 'MATCH',
    stageIndex: 1,
    seriesIndex: 0,
    loadAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('DirectorTimedTarget', () => {
  let competitionState: CompetitionState;
  let competitionRepository: Pick<ICompetitionRepository, 'findById'>;
  let timedTargetControl: Pick<ITimedTargetControl, 'start' | 'cancel' | 'getState' | 'recordUnload'>;
  let latch: ReturnType<typeof createSafetyLatch>;
  let timedTarget: DirectorTimedTarget;

  beforeEach(() => {
    competitionState = CompetitionState.create(COMPETITION_ID, SESSION_ID, P25.config)
      .startStage()
      .expireTimer()
      .advanceToNextStage()
      .startNextSeries();
    competitionRepository = { findById: vi.fn(async () => competitionState) };
    timedTargetControl = {
      start: vi.fn().mockReturnValue({}),
      cancel: vi.fn().mockReturnValue({}),
      getState: vi.fn().mockReturnValue(null),
      recordUnload: vi.fn().mockReturnValue({}),
    };
    latch = createSafetyLatch();
    timedTarget = new DirectorTimedTarget({
      competitionRepository,
      timedTargetControl,
      safetyStopControl: latch.control,
    });
  });

  function currentSequence(phase: string, sequenceId = SEQUENCE_ID) {
    vi.mocked(timedTargetControl.getState).mockReturnValue({ sequenceId, phase } as ReturnType<
      ITimedTargetControl['getState']
    >);
  }

  describe('start()', () => {
    it('arms the RulePack program at the Director supplied absolute LOAD time', async () => {
      const loadAt = new Date().toISOString();

      await timedTarget.start(COMPETITION_ID, startCommand({ loadAt }));

      expect(timedTargetControl.start).toHaveBeenCalledWith({
        sequenceId: COMMAND_ID,
        competitionId: COMPETITION_ID,
        program: expect.objectContaining({ id: 'P25_MATCH_PRECISION_240', purpose: 'MATCH' }),
        stageIndex: 1,
        seriesIndex: 0,
        targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
        loadAt: new Date(loadAt),
      });
    });

    it('arms the sighting program of the stage', async () => {
      const loadAt = new Date().toISOString();

      await timedTarget.start(
        COMPETITION_ID,
        startCommand({ programId: 'P25_SIGHTING_PRECISION_240', purpose: 'SIGHTING', loadAt }),
      );

      expect(timedTargetControl.start).toHaveBeenCalledWith({
        sequenceId: COMMAND_ID,
        competitionId: COMPETITION_ID,
        program: expect.objectContaining({ id: 'P25_SIGHTING_PRECISION_240', purpose: 'SIGHTING' }),
        stageIndex: 1,
        seriesIndex: 0,
        targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
        loadAt: new Date(loadAt),
      });
    });

    it('does not arm a sequence when safety STOP activates during the competition lookup', async () => {
      vi.mocked(competitionRepository.findById).mockImplementation(async () => {
        latch.raise();
        return competitionState;
      });

      await expect(timedTarget.start(COMPETITION_ID, startCommand())).rejects.toThrow('Safety stop');

      expect(timedTargetControl.start).not.toHaveBeenCalled();
    });

    it.each([
      { phase: 'ACTIVE', seriesIndex: 1 },
      { phase: 'SERIES_COMPLETE', seriesIndex: 0 },
    ] as const)('rejects a timed target for 1:$seriesIndex while the Lane is $phase at 1:0', async (row) => {
      competitionState = competitionAt(row.phase);

      await expect(
        timedTarget.start(COMPETITION_ID, startCommand({ seriesIndex: row.seriesIndex })),
      ).rejects.toMatchObject({
        code: 'INVALID_PHASE_TRANSITION',
        message: `Invalid phase transition: start-timed-target requires active series 1:${row.seriesIndex}; current state is ${row.phase} at 1:0`,
      });

      expect(timedTargetControl.start).not.toHaveBeenCalled();
    });

    it.each([
      { purpose: 'MATCH', programId: 'P25_MATCH_RAPID_3_7' },
      { purpose: 'SIGHTING', programId: 'P25_MATCH_PRECISION_240' },
    ] as const)(
      'rejects $programId, which is not the $purpose program at the series',
      async ({ purpose, programId }) => {
        await expect(timedTarget.start(COMPETITION_ID, startCommand({ purpose, programId }))).rejects.toThrow(
          new Error(`Timed target program ${programId} is not configured for ${purpose} at 1:0`),
        );

        expect(timedTargetControl.start).not.toHaveBeenCalled();
      },
    );

    it.each([
      {
        round: 'does not define',
        programId: 'P25_MATCH_PRECISION_240',
        config: {
          ...P25.config,
          timedTarget: {
            ...P25.config.timedTarget!,
            programs: P25.config.timedTarget!.programs.filter((program) => program.id !== 'P25_MATCH_PRECISION_240'),
          },
        },
      },
      {
        round: 'defines for another purpose',
        programId: 'P25_SIGHTING_PRECISION_240',
        config: {
          ...P25.config,
          stages: P25.config.stages.map((stage) => ({
            ...stage,
            series: stage.series.map((series) => ({ ...series, timedTargetProgramId: 'P25_SIGHTING_PRECISION_240' })),
          })),
        },
      },
    ])('rejects a configured MATCH program the round $round', async ({ programId, config }) => {
      competitionState = competitionAt('ACTIVE', config);

      await expect(timedTarget.start(COMPETITION_ID, startCommand({ programId }))).rejects.toThrow(
        new Error(`Timed target program ${programId} is unavailable`),
      );

      expect(timedTargetControl.start).not.toHaveBeenCalled();
    });

    it('rejects a timed target without a target scoring profile', async () => {
      competitionState = competitionAt('ACTIVE', {
        ...P25.config,
        targetProfileId: undefined,
        stages: P25.config.stages.map((stage) => ({ ...stage, targetProfileId: undefined })),
      });

      await expect(timedTarget.start(COMPETITION_ID, startCommand())).rejects.toThrow(
        new Error('Timed target stage has no target scoring profile'),
      );

      expect(timedTargetControl.start).not.toHaveBeenCalled();
    });
  });

  describe('recordUnload()', () => {
    const observedAt = new Date().toISOString();
    const unload = { commandId: COMMAND_ID, sequenceId: SEQUENCE_ID, observedAt, officialName: 'Range Officer' };

    it('records an UNLOAD of the current sequence', () => {
      currentSequence('AFTER_TIME');

      timedTarget.recordUnload(COMPETITION_ID, unload);

      expect(timedTargetControl.getState).toHaveBeenCalledWith(COMPETITION_ID);
      expect(timedTargetControl.recordUnload).toHaveBeenCalledWith({
        observationId: COMMAND_ID,
        sequenceId: SEQUENCE_ID,
        occurredAt: new Date(observedAt),
        officialName: 'Range Officer',
      });
    });

    it.each([
      { current: 'no sequence', sequenceId: null },
      { current: 'another sequence', sequenceId: '18888888-8888-4888-a888-888888888888' },
    ])('rejects an UNLOAD while $current is current', ({ sequenceId }) => {
      if (sequenceId) currentSequence('AFTER_TIME', sequenceId);

      expect(() => timedTarget.recordUnload(COMPETITION_ID, unload)).toThrow(
        new Error('UNLOAD sequence is not current'),
      );

      expect(timedTargetControl.recordUnload).not.toHaveBeenCalled();
    });
  });

  describe('cancel()', () => {
    it('cancels only the current sequence', () => {
      currentSequence('FIRING');

      timedTarget.cancel(COMPETITION_ID, { sequenceId: SEQUENCE_ID, reason: 'Range interruption' });

      expect(timedTargetControl.cancel).toHaveBeenCalledWith({ sequenceId: SEQUENCE_ID, reason: 'Range interruption' });
    });

    it('acknowledges a cancel of a finished sequence without cancelling it again', () => {
      currentSequence('COMPLETE');

      timedTarget.cancel(COMPETITION_ID, { sequenceId: SEQUENCE_ID, reason: 'Range interruption' });

      expect(timedTargetControl.cancel).not.toHaveBeenCalled();
    });

    it('rejects a cancel of a sequence that is not current', () => {
      currentSequence('FIRING', '18888888-8888-4888-a888-888888888888');

      expect(() =>
        timedTarget.cancel(COMPETITION_ID, { sequenceId: SEQUENCE_ID, reason: 'Range interruption' }),
      ).toThrow(new Error(`Timed target sequence ${SEQUENCE_ID} is not current`));

      expect(timedTargetControl.cancel).not.toHaveBeenCalled();
    });
  });
});
