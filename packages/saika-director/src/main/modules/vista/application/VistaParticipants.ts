// SPDX-License-Identifier: Apache-2.0
import type { VistaParticipant } from '@sasakiuri/saika-protocol/Vista';

import type { ParticipantRecord } from '@/main/modules/championship';
import type { CompetitionShotObservation } from '@/main/modules/mqtt';

import { projectLaneClock } from './VistaClocks';
import { createParticipantShotReader } from './VistaParticipantShots';
import { indexLatestDecisions } from './VistaResultIndex';
import type { Lane, SavedSource, VistaOperations } from './VistaSourceModel';
import { vistaDigest } from './directorVistaDefinition';

type LaneState = NonNullable<Lane['competitionState']>;
type Decision = VistaOperations['decisions'][number];

export interface ParticipantReaders {
  readonly now: () => number;
  participant(id: string): ParticipantRecord | null;
}

/** Keep the saved Lane order. A completed transfer retires the origin Lane from the display. */
export function projectVistaParticipants(
  source: SavedSource,
  observations: readonly CompetitionShotObservation[],
  operations: VistaOperations,
  readers: ParticipantReaders,
): VistaParticipant[] {
  const { completedTransfers: completed, decisions, shootOff } = operations;
  const retired = new Set(completed.map((request) => request.sourceLaneId));
  const joined = new Set(source.competition.laneIds);
  const confirmed = new Set(source.confirmedLaneIds);
  const latest = indexLatestDecisions(decisions);
  const shootOffLanes = new Set(shootOff?.eligibleLaneIds);
  const readShots = createParticipantShotReader(source, observations, operations);
  return source.lanes
    .filter((lane) => joined.has(lane.laneId) && !retired.has(lane.laneId))
    .map((lane) => {
      const state = lane.competitionState!;
      const score =
        lane.score?.sessionId === state.sessionId && lane.score.acc === source.definition!.scoring ? lane.score : null;
      const athlete = lane.assignment?.athlete;
      const participant = athlete ? readers.participant(athlete.id) : null;
      const { shots, historyComplete, transferIds } = readShots(lane.laneId, state, score);
      const decision = latest.get(lane.laneId);
      const activeShootOff = shootOffLanes.has(lane.laneId) ? shootOff : null;
      const dataState = source.competition.finishedAt ? savedState(state, score) : liveState(source, lane, confirmed);
      return {
        ...identity(lane, state, participant),
        assignmentRevision: vistaDigest({
          laneId: lane.laneId,
          sessionId: state.sessionId,
          assignment: lane.assignment,
          transfers: transferIds,
        }),
        dataState,
        status: participantStatus(state, participant, decision, activeShootOff),
        total: state.currentStage.scored && score ? score.totalScoreX10 / 10 : null,
        shotCount: state.currentStage.scored ? (score?.totalShotCount ?? null) : state.currentSeries.shotsRecorded,
        currentStage: state.currentStage.index,
        currentSeries: activeShootOff ? activeShootOff.iteration - 1 : state.currentSeries.index,
        mode: shootingMode(state, activeShootOff),
        series:
          score?.stages.flatMap((stage) =>
            stage.series.map((series) => ({
              stage: stage.stageIndex,
              index: series.seriesIndex,
              total: series.seriesTotalX10 / 10,
            })),
          ) ?? [],
        shots,
        historyComplete,
        // The Final ledger does not preserve the acknowledged shoot-off timer origin.
        clock:
          dataState === 'stale' || activeShootOff ? null : projectLaneClock(source, state, lane.safetyState, readers),
      };
    });
}

function identity(
  lane: Lane,
  state: LaneState,
  participant: ParticipantRecord | null,
): Pick<VistaParticipant, 'id' | 'laneId' | 'laneName' | 'name' | 'affiliation'> {
  const athlete = lane.assignment?.athlete;
  return {
    id: athlete?.id || `${lane.laneId}:${state.sessionId}`,
    laneId: lane.laneId,
    laneName: lane.laneAlias || (lane.firingPointNumber ? `Lane ${lane.firingPointNumber}` : lane.laneId),
    name: participant?.playerName ?? athlete?.name ?? null,
    affiliation: participant?.affiliation ?? athlete?.teamName ?? null,
  };
}

/** A finished Lane is saved only if the score and the state name the same finish command. */
function savedState(state: LaneState, score: Lane['score']): VistaParticipant['dataState'] {
  if (state.phase !== 'FINISHED' || !state.finalSnapshotCommandId) return 'stale';
  return state.finalSnapshotCommandId === score?.finalSnapshotCommandId ? 'saved' : 'stale';
}

function liveState(source: SavedSource, lane: Lane, confirmed: ReadonlySet<string>): VistaParticipant['dataState'] {
  if (!source.upstreamConnected || !confirmed.has(lane.laneId)) return 'stale';
  if (lane.hardware && lane.hardware.connection.status !== 'connected') return 'stale';
  return 'live';
}

function participantStatus(
  state: LaneState,
  participant: ParticipantRecord | null,
  decision: Decision | undefined,
  shootOff: VistaOperations['shootOff'],
): VistaParticipant['status'] {
  if (participant?.entryStatus && participant.entryStatus !== 'COMPETING') return participant.entryStatus;
  if (decision) return eliminationStatus(decision);
  if (!shootOff) return state.phase;
  return shootOff.status === 'AWAITING_RESOLUTION' ? 'Shoot-off · awaiting resolution' : 'Shoot-off';
}

function shootingMode(state: LaneState, shootOff: VistaOperations['shootOff']): VistaParticipant['mode'] {
  if (shootOff) return 'shoot-off';
  if (state.interruption?.status === 'SIGHTING') return 'sighting';
  return state.currentStage.scored ? 'match' : 'sighting';
}

/** The participant status a Final checkpoint decision shows. */
export function eliminationStatus(decision: Decision): string {
  return `${decision.commandCompleted ? 'Eliminated' : 'Elimination pending'} · rank ${decision.rank} · after shot ${decision.afterShot}`;
}
