// SPDX-License-Identifier: Apache-2.0
import type { RuleCommandParticipantExecution } from '@sasakiuri/saika-rules';

import { requireCompetition } from '@/main/modules/competition/application/requireCompetition';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { type ICompetitionShootOffControl, shootOffWindowForRetry } from '@/main/modules/competition-shoot-off';
import { assertSafetyStopCleared, type ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import { isTerminalTimedTargetPhase, type ITimedTargetControl } from '@/main/modules/timed-target';
import { timedTargetProgramTiming } from '@/main/modules/timed-target/domain/TimedTargetSchedule';

import { invalidDirectorTransition, type WaitForDirectorStart } from './DirectorProgression';

interface StartShootOff {
  /** Also names the timed-target sequence of a timed shoot-off. */
  readonly commandId: string;
  readonly runId: string;
  readonly iteration: number;
  readonly timerStartAt: string;
  /** The window of a shoot-off without a timed-target program. */
  readonly timerDurationSeconds?: number | undefined;
  readonly shotsPerLane: number;
  /** The Lanes of the shoot-off, in the order a sequential program runs them. */
  readonly targetLaneIds: readonly string[];
  readonly timedTarget?:
    { readonly programId: string; readonly participantExecution: RuleCommandParticipantExecution } | undefined;
}

interface DirectorShootOffDeps {
  readonly competitionRepository: Pick<ICompetitionRepository, 'findById'>;
  readonly shootOffControl: Pick<ICompetitionShootOffControl, 'open' | 'close' | 'getState'>;
  readonly timedTargetControl: Pick<ITimedTargetControl, 'start' | 'cancel' | 'getState'>;
  readonly safetyStopControl: Pick<ILaneSafetyStopControl, 'isStopped' | 'getState'>;
  readonly laneIdentity: Pick<LaneIdentity, 'laneId'>;
}

/** Opens and closes the Final shoot-off window Director commands, with its timed-target sequence when it has one. */
export class DirectorShootOff {
  constructor(private readonly deps: DirectorShootOffDeps) {}

  /**
   * Opens this Lane's shoot-off window after a completed Final series. A timed shoot-off arms the round's SHOOT_OFF
   * program without waiting, to load at the Director start time (in SEQUENTIAL execution after the programs and pauses
   * of the Lanes listed before this one), and opens the window for the program's duration from that load. Any other
   * shoot-off waits for the Director start time and opens the window for the commanded duration.
   */
  async start(
    competitionId: string,
    command: StartShootOff,
    waitUntil: WaitForDirectorStart,
    assertStillJoined?: () => void,
  ): Promise<void> {
    const competition = await requireCompetition(this.deps.competitionRepository, competitionId);
    assertStillJoined?.();
    if (!competition.isFinal() || competition.phase !== 'SERIES_COMPLETE') {
      throw invalidDirectorTransition('start-shoot-off', competition, 'a completed Final series');
    }
    const { timedTarget } = command;
    let { timerStartAt, timerDurationSeconds } = command;
    let timedSequenceId: string | null = null;

    if (timedTarget) {
      // Program ids are unique within a round, so the id lookup finds the only candidate.
      const candidate = competition.timedTargetProgram(timedTarget.programId);
      const program = candidate?.purpose === 'SHOOT_OFF' ? candidate : undefined;
      if (!program) throw new Error(`Shoot-off timed target program ${timedTarget.programId} is unavailable`);
      const programShots = program.exposures.reduce((sum, exposure) => sum + exposure.maximumShots, 0);
      if (programShots !== command.shotsPerLane) {
        throw new Error(`Shoot-off timed target program ${program.id} requires ${programShots} shots`);
      }
      const laneIndex = command.targetLaneIds.indexOf(this.deps.laneIdentity.laneId());
      if (laneIndex < 0) throw new Error(`Lane ${this.deps.laneIdentity.laneId()} has no shoot-off schedule`);
      const timing = timedTargetProgramTiming(program);
      const sequentialOffsetMilliseconds =
        timedTarget.participantExecution === 'SEQUENTIAL' ? laneIndex * timing.nextLoadMs : 0;
      const loadAt = new Date(Date.parse(timerStartAt) + sequentialOffsetMilliseconds);
      timerStartAt = loadAt.toISOString();
      timerDurationSeconds = Math.ceil(timing.durationMs / 1_000);
      const targetProfileId = competition.effectiveTargetProfileId;
      if (!targetProfileId) throw new Error('Timed target Final stage has no target scoring profile');
      assertSafetyStopCleared(this.deps.safetyStopControl, 'start-shoot-off');
      // Starting the target can immediately publish LOAD, before open() checks for a retry.
      const retry = shootOffWindowForRetry(this.deps.shootOffControl.getState(), {
        competitionId,
        runId: command.runId,
        iteration: command.iteration,
        shotsPerLane: command.shotsPerLane,
        timedTargetProgramId: timedTarget.programId,
      });
      if (retry?.status === 'COMPLETE') return;
      const timedState = this.deps.timedTargetControl.start({
        sequenceId: command.commandId,
        competitionId,
        program,
        stageIndex: competition.currentStageIndex,
        seriesIndex: competition.currentSeriesIndex,
        targetProfileId,
        loadAt,
      });
      timedSequenceId = timedState.sequenceId;
    } else {
      const assertStartAllowed = await waitUntil(timerStartAt);
      const current = await requireCompetition(this.deps.competitionRepository, competitionId);
      assertStartAllowed();
      assertStillJoined?.();
      if (
        !current.isFinal() ||
        current.phase !== 'SERIES_COMPLETE' ||
        current.sessionId !== competition.sessionId ||
        current.currentStageIndex !== competition.currentStageIndex ||
        current.currentSeriesIndex !== competition.currentSeriesIndex
      ) {
        throw invalidDirectorTransition('start-shoot-off', current, 'the same completed Final series and session');
      }
    }
    if (timerDurationSeconds === undefined) throw new Error('Shoot-off duration is unavailable');
    // The competition lookup yields. Recheck the independent safety latch
    // immediately before the synchronous window write so a concurrent STOP
    // can never be followed by a newly opened shoot-off window.
    try {
      assertSafetyStopCleared(this.deps.safetyStopControl, 'start-shoot-off');
      const state = this.deps.shootOffControl.open({
        competitionId,
        runId: command.runId,
        iteration: command.iteration,
        timerStartAt,
        timerDurationSeconds,
        shotsPerLane: command.shotsPerLane,
        ...(timedTarget ? { timedTargetProgramId: timedTarget.programId } : {}),
      });
      if (state.status !== 'OPEN' && state.status !== 'COMPLETE') {
        throw new Error(`Unexpected shoot-off window state: ${String(state.status)}`);
      }
    } catch (error) {
      if (timedSequenceId) {
        this.deps.timedTargetControl.cancel({
          sequenceId: timedSequenceId,
          reason: 'Shoot-off acquisition window could not be opened',
        });
      }
      throw error;
    }
  }

  /** Closes the shoot-off window and cancels its timed-target sequence unless that already ended. */
  stop(competitionId: string, command: { readonly runId: string; readonly iteration: number }): void {
    this.deps.shootOffControl.close(competitionId, command.runId, command.iteration);
    const timedState = this.deps.timedTargetControl.getState(competitionId);
    if (timedState?.purpose === 'SHOOT_OFF' && !isTerminalTimedTargetPhase(timedState.phase)) {
      this.deps.timedTargetControl.cancel({
        sequenceId: timedState.sequenceId,
        reason: 'Shoot-off firing was closed by the Director',
      });
    }
  }
}
