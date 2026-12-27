// SPDX-License-Identifier: Apache-2.0

export interface CompetitionShootOffWindow {
  readonly competitionId: string;
  readonly runId: string;
  readonly iteration: number;
  readonly timerStartAt: string;
  readonly timerDurationSeconds: number;
  readonly shotsPerLane: number;
  /** Present when shot acceptance is additionally gated by a RulePack timed-target sequence. */
  readonly timedTargetProgramId?: string;
  readonly status: 'OPEN' | 'COMPLETE';
  readonly recordedShotIds: readonly string[];
}

export interface OpenCompetitionShootOffWindowInput {
  readonly competitionId: string;
  readonly runId: string;
  readonly iteration: number;
  readonly timerStartAt: string;
  readonly timerDurationSeconds: number;
  readonly shotsPerLane: number;
  readonly timedTargetProgramId?: string;
}

/** A retry may reschedule a round, but cannot replace its shots or change their authorization. */
export function shootOffWindowForRetry(
  current: CompetitionShootOffWindow | null,
  input: Pick<
    OpenCompetitionShootOffWindowInput,
    'competitionId' | 'runId' | 'iteration' | 'shotsPerLane' | 'timedTargetProgramId'
  >,
): CompetitionShootOffWindow | null {
  if (
    !current ||
    current.competitionId !== input.competitionId ||
    current.runId !== input.runId ||
    current.iteration !== input.iteration
  )
    return null;
  if (current.status === 'COMPLETE' || current.recordedShotIds.length === 0) return current;
  if (current.shotsPerLane !== input.shotsPerLane) {
    throw new Error('Cannot change the shoot-off shot count after a shot has been recorded');
  }
  if (current.timedTargetProgramId !== input.timedTargetProgramId) {
    throw new Error('Cannot change the shoot-off timed-target program after a shot has been recorded');
  }
  return current;
}

export interface ICompetitionShootOffControl {
  open(input: OpenCompetitionShootOffWindowInput): CompetitionShootOffWindow;
  close(competitionId: string, runId: string, iteration: number): void;
  getState(): CompetitionShootOffWindow | null;
  canAcceptShot(competitionId: string, at: Date): boolean;
  recordShot(competitionId: string, shotId: string, at: Date): CompetitionShootOffWindow;
}
