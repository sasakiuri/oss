// SPDX-License-Identifier: Apache-2.0
import { requireCompetition } from '@/main/modules/competition/application/requireCompetition';
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { LaneInterruptionRecord } from '@/main/modules/competition-interruption';
import { assertSafetyStopCleared, type ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

import {
  AdvanceStageToken,
  EndStageToken,
  FinishCompetitionToken,
  StartNextSeriesToken,
  StartStageToken,
} from './tokens';

/**
 * Waits until a Director start time; rejects if the Lane leaves the competition first. The check it resolves to
 * rejects the same way later, for a step that yields again before it changes the competition.
 */
export type WaitForDirectorStart = (startAt: string) => Promise<() => void>;

/** The Director timer a start command carries. */
interface DirectorTimer {
  readonly timerStartAt: string;
  readonly timerDurationSeconds?: number | undefined;
}

interface AdvanceSeries extends Partial<DirectorTimer> {
  readonly stageIndex: number;
  readonly fromSeriesIndex: number;
  /** Only completes an advance that already persisted its destination. */
  readonly resumeOnly?: boolean | undefined;
}

interface DirectorProgressionDeps {
  readonly commandBus: Pick<CommandBus, 'execute'>;
  readonly timerService: Pick<ICompetitionTimer, 'startAt' | 'expire'>;
  readonly competitionRepository: Pick<ICompetitionRepository, 'findById'>;
  readonly safetyStopControl: Pick<ILaneSafetyStopControl, 'isStopped' | 'getState'>;
}

/**
 * Moves the Lane competition through the stages and series Director commands. Director retries a command until every
 * Lane acknowledges it, so each step accepts a Lane that already applied it and completes a transition that an
 * earlier attempt left half-done. The safety stop is checked again after every wait or lookup that precedes a change.
 */
export class DirectorProgression {
  constructor(private readonly deps: DirectorProgressionDeps) {}

  /** Starts the sighting stage and its timer at the Director start time; a retry restarts only the timer. */
  async startSighting(competitionId: string, command: DirectorTimer, waitUntil: WaitForDirectorStart): Promise<void> {
    const assertStillJoined = await waitUntil(command.timerStartAt);
    assertSafetyStopCleared(this.deps.safetyStopControl, 'start-sighting');
    const state = await requireCompetition(this.deps.competitionRepository, competitionId);
    // The lookup yields: a leave or disconnect that landed meanwhile must still prevent the start.
    assertStillJoined();
    assertSafetyStopCleared(this.deps.safetyStopControl, 'start-sighting');
    if (state.phase === 'IDLE') {
      await this.deps.commandBus.execute(StartStageToken, { competitionId });
      assertStillJoined();
      await this.startTimer(command, competitionId, assertStillJoined);
      return;
    }

    // A retry must never invoke StartStage on an ACTIVE competition: that
    // command rotates the session and resets the Lane to IDLE.
    // Restart the shared sighting timer only while the Lane is still in the
    // sighting stage; later states mean this operation has been superseded.
    if (state.isSightingStage() && state.phase === 'ACTIVE') {
      await this.startTimer(command, competitionId, assertStillJoined);
    }
  }

  /** Ends the running sighting stage; a Lane past it has already applied the command. */
  async endSighting(competitionId: string, assertStillJoined?: () => void): Promise<void> {
    const state = await requireCompetition(this.deps.competitionRepository, competitionId);
    assertStillJoined?.();
    if (state.isSightingStage() && state.phase === 'ACTIVE') {
      await this.deps.commandBus.execute(EndStageToken, { competitionId });
      return;
    }
    if (state.phase === 'IDLE') {
      throw invalidDirectorTransition('end-sighting', state, 'an active or completed sighting stage');
    }
    // SERIES_COMPLETE in the sighting stage, or any later scored stage,
    // means the transition was already applied.
  }

  /**
   * Enters the first match series at the Director start time. A conventional match starts the generic MATCH timer;
   * a timed-target match runs on its program and must not carry one.
   */
  async startMatch(competitionId: string, command: DirectorTimer, waitUntil: WaitForDirectorStart): Promise<void> {
    const assertStillJoined = await waitUntil(command.timerStartAt);
    assertSafetyStopCleared(this.deps.safetyStopControl, 'start-match');
    const state = await requireCompetition(this.deps.competitionRepository, competitionId);
    // The lookup yields: a leave or disconnect that landed meanwhile must still prevent the start.
    assertStillJoined();
    assertSafetyStopCleared(this.deps.safetyStopControl, 'start-match');
    const matchStageIndex = state.firstScoredStageIndex();
    if (matchStageIndex < 0) {
      throw invalidDirectorTransition('start-match', state, 'a configured scored stage');
    }
    const matchStage = state.config.stages[matchStageIndex]!;
    const independentlyTimed = matchStage.series.some((series) => series.timedTargetProgramId !== undefined);
    const genericDuration = command.timerDurationSeconds;
    if (independentlyTimed && genericDuration !== undefined) {
      throw new Error('A timed-target match must not use a generic MATCH timer');
    }
    if (!independentlyTimed && genericDuration === undefined) {
      throw new Error('A conventional match requires timerDurationSeconds');
    }

    if (state.currentStageIndex < matchStageIndex) {
      if (!state.isSightingStage() || state.phase !== 'SERIES_COMPLETE') {
        throw invalidDirectorTransition('start-match', state, 'a completed sighting stage');
      }
      await this.deps.commandBus.execute(AdvanceStageToken, { competitionId });
      assertStillJoined();
      assertSafetyStopCleared(this.deps.safetyStopControl, 'start-match');
      await this.deps.commandBus.execute(StartNextSeriesToken, { competitionId });
      assertStillJoined();
      await this.startTimer(command, competitionId, assertStillJoined);
      return;
    }

    if (
      state.currentStageIndex === matchStageIndex &&
      state.currentSeriesIndex === 0 &&
      (state.phase === 'STAGE_ENTERED' || state.phase === 'SERIES_ENTERED')
    ) {
      // AdvanceStage succeeded but StartNextSeries did not. Resume only the
      // missing half of the transition.
      await this.deps.commandBus.execute(StartNextSeriesToken, { competitionId });
      assertStillJoined();
      await this.startTimer(command, competitionId, assertStillJoined);
      return;
    }

    if (state.currentStageIndex === matchStageIndex && state.currentSeriesIndex === 0 && state.phase === 'ACTIVE') {
      await this.startTimer(command, competitionId, assertStillJoined);
    }
    // A Lane already beyond the first match series has also completed this
    // operation; do not rewind it or restart its timer.
  }

  /**
   * Advances from the completed series `stageIndex:fromSeriesIndex` and starts the next one, at the Director start
   * time when the command carries one. A Lane at or past the destination only completes a missing StartNextSeries.
   */
  async advanceSeries(
    competitionId: string,
    command: AdvanceSeries,
    waitUntil: WaitForDirectorStart,
    assertStillJoined?: () => void,
  ): Promise<void> {
    const state = await requireCompetition(this.deps.competitionRepository, competitionId);
    assertStillJoined?.();
    if (state.phase === 'FINISHED') return;
    const { stageIndex, fromSeriesIndex } = command;
    const resumeOnly = command.resumeOnly === true;
    const sourceStage = state.config.stages[stageIndex];
    if (!sourceStage?.series[fromSeriesIndex]) {
      throw invalidDirectorTransition('advance-series', state, `existing series ${stageIndex}:${fromSeriesIndex}`);
    }

    const sourceComparison = state.comparePosition(stageIndex, fromSeriesIndex);
    if (sourceComparison < 0) {
      throw invalidDirectorTransition('advance-series', state, `series ${stageIndex}:${fromSeriesIndex}`);
    }
    if (resumeOnly && sourceComparison > 0) return;
    if (resumeOnly && sourceComparison === 0 && state.phase === 'ACTIVE') return;
    if (sourceComparison === 0 && (state.phase === 'SERIES_ENTERED' || state.phase === 'STAGE_ENTERED')) {
      // Every Lane may already have persisted the destination, including the
      // final series where there is no further position. Resume the missing
      // StartNextSeries step at the current position.
      await this.startNextSeries(command, competitionId, waitUntil, assertStillJoined);
      return;
    }
    if (resumeOnly) return;

    const nextPosition = state.nextPosition(stageIndex, fromSeriesIndex);
    if (!nextPosition) {
      throw invalidDirectorTransition('advance-series', state, `a series after ${stageIndex}:${fromSeriesIndex}`);
    }
    if (sourceComparison > 0) {
      if (
        state.currentStageIndex === nextPosition.stageIndex &&
        state.currentSeriesIndex === nextPosition.seriesIndex &&
        (state.phase === 'SERIES_ENTERED' || state.phase === 'STAGE_ENTERED')
      ) {
        // AdvanceStage persisted, but StartNextSeries failed. Complete the
        // second half without advancing again.
        await this.startNextSeries(command, competitionId, waitUntil, assertStillJoined);
      }
      // At the expected destination or later, the command is already done.
      return;
    }
    if (state.phase !== 'SERIES_COMPLETE') {
      throw invalidDirectorTransition('advance-series', state, `completed series ${stageIndex}:${fromSeriesIndex}`);
    }

    await this.deps.commandBus.execute(AdvanceStageToken, { competitionId });
    await this.startNextSeries(command, competitionId, waitUntil, assertStillJoined);
  }

  /** Finishes the competition; a retry after it finished has already applied the command. */
  async finish(competitionId: string): Promise<void> {
    try {
      await this.deps.commandBus.execute(FinishCompetitionToken, { competitionId });
    } catch (error) {
      if ((error as { code?: string }).code !== 'COMPETITION_ALREADY_FINISHED') throw error;
    }
  }

  /** Starts the timer Director started, unless the competition has finished. */
  async timerStarted(
    competitionId: string,
    timer: { readonly timerStartAt: string; readonly timerDurationSeconds: number },
    assertStillJoined?: () => void,
  ): Promise<void> {
    if ((await requireCompetition(this.deps.competitionRepository, competitionId)).phase === 'FINISHED') return;
    assertStillJoined?.();
    assertSafetyStopCleared(this.deps.safetyStopControl, 'timer-started');
    await this.deps.timerService.startAt(
      competitionId,
      timer.timerStartAt,
      timer.timerDurationSeconds,
      assertStillJoined,
    );
  }

  /** Expires the timer Director reports expired, unless the competition has finished. */
  async timerExpired(competitionId: string, assertStillJoined?: () => void): Promise<void> {
    if ((await requireCompetition(this.deps.competitionRepository, competitionId)).phase === 'FINISHED') return;
    assertStillJoined?.();
    await this.deps.timerService.expire(competitionId);
  }

  /**
   * An `advance-series` without a new timer may still move through the stage clock that an official resume
   * restarted, while the Lane interruption record stays active.
   */
  async continuesInterruptedStage(
    competitionId: string,
    command: AdvanceSeries,
    interruption: LaneInterruptionRecord,
  ): Promise<boolean> {
    const state = await requireCompetition(this.deps.competitionRepository, competitionId);
    return (
      state.usesStageTimer &&
      state.canUpdateTimer() &&
      (state.phase === 'SERIES_COMPLETE' || state.phase === 'SERIES_ENTERED') &&
      command.stageIndex === state.currentStageIndex &&
      command.timerStartAt === undefined &&
      command.timerDurationSeconds === undefined &&
      (interruption.status === 'SIGHTING' || interruption.status === 'RUNNING_MATCH') &&
      (state.phase === 'SERIES_ENTERED' ||
        command.resumeOnly === true ||
        state.currentSeriesIndex + 1 < state.currentStageConfig.series.length)
    );
  }

  private startTimer(command: DirectorTimer, competitionId: string, assertStartAllowed: () => void): Promise<void> {
    const durationSeconds = command.timerDurationSeconds;
    if (durationSeconds === undefined) return Promise.resolve();
    assertSafetyStopCleared(this.deps.safetyStopControl, 'timer-started');
    return this.deps.timerService.startAt(competitionId, command.timerStartAt, durationSeconds, assertStartAllowed);
  }

  private async startNextSeries(
    command: Partial<DirectorTimer>,
    competitionId: string,
    waitUntil: WaitForDirectorStart,
    assertStillJoined?: () => void,
  ): Promise<void> {
    const { timerStartAt } = command;
    const assertStartAllowed = timerStartAt ? await waitUntil(timerStartAt) : assertStillJoined;
    assertStartAllowed?.();
    assertSafetyStopCleared(this.deps.safetyStopControl, 'advance-series');
    await this.deps.commandBus.execute(StartNextSeriesToken, { competitionId });
    const { timerDurationSeconds } = command;
    if (timerStartAt && timerDurationSeconds) {
      assertStartAllowed?.();
      await this.deps.timerService.startAt(competitionId, timerStartAt, timerDurationSeconds, assertStartAllowed);
    }
  }
}

/** The error of a Director command that does not apply to the competition's current position. */
export function invalidDirectorTransition(action: string, state: CompetitionState, expected: string): Error {
  return ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
    detail: `${action} requires ${expected}; current state is ${state.phase} at ${state.currentStageIndex}:${state.currentSeriesIndex}`,
  });
}
