// SPDX-License-Identifier: Apache-2.0
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { resolveCompetitionTargetMode } from '@/main/modules/competition/domain/CompetitionTargetModePolicy';
import type { SeriesDefinition, StageDefinition } from '@/main/modules/competition/domain/CompetitionTypeDefinition';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import type { ILaneAssignmentReader } from '@/main/modules/lane-assignment';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { Session } from '@/main/modules/session/domain/Session';
import type { ITimedTargetControl } from '@/main/modules/timed-target';

import type { LaneSignalContext } from '../domain/LaneSignalContext';

/** The Lane state a signal context is captured from. */
export interface LaneSignalContextSources {
  readonly competitions: ICompetitionRepository;
  readonly sessions: ISessionRepository;
  readonly assignments: Pick<ILaneAssignmentReader, 'current'>;
  readonly interruptions: Pick<ICompetitionInterruptionControl, 'get'>;
  readonly timedTargets: Pick<ITimedTargetControl, 'getState'>;
}

/** The refusals that name the signal being raised. */
export interface LaneSignalContextWording {
  readonly inactiveCompetition: string;
  readonly unassignedAthlete: string;
}

/** A captured context with the Lane state it was read from, for a signal that captures more. */
export interface CapturedLaneSignalContext {
  readonly context: LaneSignalContext;
  readonly competition: CompetitionState;
  readonly session: Session;
  readonly stage: StageDefinition;
}

/** Reads the active competition, assigned athlete, open session and current exposure as one trusted snapshot. */
export async function captureLaneSignalContext(
  { competitions, sessions, assignments, timedTargets, interruptions }: LaneSignalContextSources,
  wording: LaneSignalContextWording,
): Promise<CapturedLaneSignalContext> {
  const competition = await competitions.findActive();
  if (!competition || competition.phase === 'FINISHED') throw new Error(wording.inactiveCompetition);

  const assignment = assignments.current(competition.id);
  if (!assignment?.athlete) throw new Error(wording.unassignedAthlete);

  const session = await sessions.findById(competition.sessionId);
  if (!session || session.isFinished) throw new Error(`Active session ${competition.sessionId} is unavailable`);

  const stage: StageDefinition | undefined = competition.config.stages[competition.currentStageIndex];
  const series: SeriesDefinition | undefined = stage?.series[competition.currentSeriesIndex];
  if (!stage || !series) throw new Error('The current competition stage and series are unavailable');

  const timedTargetState = timedTargets.getState(competition.id);
  const currentTimedTarget =
    timedTargetState?.stageIndex === competition.currentStageIndex &&
    timedTargetState.seriesIndex === competition.currentSeriesIndex
      ? timedTargetState
      : null;
  // A newly rotated session starts in sighting mode. MATCH shots do not switch that default.
  const ordinaryMatch =
    competition.phase === 'ACTIVE' &&
    currentTimedTarget?.purpose === 'MATCH' &&
    currentTimedTarget.phase !== 'CANCELLED' &&
    !currentTimedTarget.executionContext &&
    currentTimedTarget.programId === series.timedTargetProgramId &&
    !resolveCompetitionTargetMode(competition, session.allShots, interruptions.get(competition.id)).officialSighting;
  const phase = ordinaryMatch ? 'MATCH' : session.mode.value;
  const configuredProgramId = phase === 'SIGHTING' ? stage.sightingTimedTargetProgramId : series.timedTargetProgramId;

  return {
    context: {
      competitionId: competition.id,
      sessionId: competition.sessionId,
      participantId: assignment.athlete.id,
      participantName: assignment.athlete.name,
      startNumber: String(assignment.athlete.startNumber),
      phase,
      stageIndex: competition.currentStageIndex,
      seriesIndex: competition.currentSeriesIndex,
      seriesShotLimit: series.maxShots > 0 ? series.maxShots : null,
      recordedShots: competition.seriesShotCount,
      timedTargetProgramId: currentTimedTarget?.programId ?? configuredProgramId ?? null,
      exposureIndex: currentTimedTarget?.exposureIndex ?? null,
    },
    competition,
    session,
    stage,
  };
}
