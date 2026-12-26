// SPDX-License-Identifier: Apache-2.0
import { requireCompetition } from '@/main/modules/competition/application/requireCompetition';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { assertSafetyStopCleared, type ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import { isTerminalTimedTargetPhase, type ITimedTargetControl } from '@/main/modules/timed-target';

import { invalidDirectorTransition } from './DirectorProgression';

interface StartTimedTarget {
  /** Also names the sequence. */
  readonly commandId: string;
  readonly programId: string;
  readonly purpose: 'SIGHTING' | 'MATCH';
  readonly stageIndex: number;
  readonly seriesIndex: number;
  /** Director's absolute LOAD time. */
  readonly loadAt: string;
}

interface DirectorTimedTargetDeps {
  readonly competitionRepository: Pick<ICompetitionRepository, 'findById'>;
  readonly timedTargetControl: Pick<ITimedTargetControl, 'start' | 'cancel' | 'getState' | 'recordUnload'>;
  readonly safetyStopControl: Pick<ILaneSafetyStopControl, 'isStopped' | 'getState'>;
}

/** Runs the timed-target sequences Director commands for the series of the competition. */
export class DirectorTimedTarget {
  constructor(private readonly deps: DirectorTimedTargetDeps) {}

  /** Arms the SIGHTING program of the active stage or the MATCH program of the active series. */
  async start(competitionId: string, command: StartTimedTarget, assertStillJoined?: () => void): Promise<void> {
    const competition = await requireCompetition(this.deps.competitionRepository, competitionId);
    assertStillJoined?.();
    if (
      competition.phase !== 'ACTIVE' ||
      competition.currentStageIndex !== command.stageIndex ||
      competition.currentSeriesIndex !== command.seriesIndex
    ) {
      throw invalidDirectorTransition(
        'start-timed-target',
        competition,
        `active series ${command.stageIndex}:${command.seriesIndex}`,
      );
    }
    const { purpose } = command;
    const expectedProgramId =
      purpose === 'SIGHTING'
        ? competition.currentStageConfig.sightingTimedTargetProgramId
        : competition.currentSeriesConfig.timedTargetProgramId;
    if (!expectedProgramId || expectedProgramId !== command.programId) {
      throw new Error(
        `Timed target program ${String(command.programId)} is not configured for ${purpose} at ${competition.currentStageIndex}:${competition.currentSeriesIndex}`,
      );
    }
    const program = competition.timedTargetProgram(expectedProgramId);
    if (!program || program.purpose !== purpose) {
      throw new Error(`Timed target program ${expectedProgramId} is unavailable`);
    }
    const targetProfileId = competition.effectiveTargetProfileId;
    if (!targetProfileId) throw new Error('Timed target stage has no target scoring profile');
    // The repository lookup above yields. Recheck the independent safety
    // latch immediately before arming the authoritative schedule.
    assertSafetyStopCleared(this.deps.safetyStopControl, 'start-timed-target');
    this.deps.timedTargetControl.start({
      sequenceId: command.commandId,
      competitionId,
      program,
      stageIndex: competition.currentStageIndex,
      seriesIndex: competition.currentSeriesIndex,
      targetProfileId,
      loadAt: new Date(command.loadAt),
    });
  }

  /** Records the official's UNLOAD observation for the current sequence. */
  recordUnload(
    competitionId: string,
    command: {
      readonly commandId: string;
      readonly sequenceId: string;
      readonly observedAt: string;
      readonly officialName: string;
    },
  ): void {
    const control = this.deps.timedTargetControl;
    const current = control.getState(competitionId);
    if (!current || current.sequenceId !== command.sequenceId) throw new Error('UNLOAD sequence is not current');
    control.recordUnload({
      observationId: command.commandId,
      sequenceId: command.sequenceId,
      occurredAt: new Date(command.observedAt),
      officialName: command.officialName,
    });
  }

  /** Cancels the current sequence unless it already ended. */
  cancel(competitionId: string, command: { readonly sequenceId: string; readonly reason: string }): void {
    const control = this.deps.timedTargetControl;
    const current = control.getState(competitionId);
    if (!current || current.sequenceId !== command.sequenceId) {
      throw new Error(`Timed target sequence ${String(command.sequenceId)} is not current`);
    }
    if (!isTerminalTimedTargetPhase(current.phase)) {
      control.cancel({ sequenceId: current.sequenceId, reason: command.reason });
    }
  }
}
