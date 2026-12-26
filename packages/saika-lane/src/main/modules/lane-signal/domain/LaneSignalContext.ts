// SPDX-License-Identifier: Apache-2.0
import { nonNegativeInteger, optionalText, positiveInteger, requiredText } from '@/main/shared-infra/validation';

/**
 * Where the assigned athlete was in the competition when a Lane-owned signal (a qualification malfunction or an
 * EST complaint) was raised. An official reviews it as the Lane captured it.
 */
export interface LaneSignalContext {
  readonly competitionId: string;
  readonly sessionId: string;
  readonly participantId: string;
  readonly participantName: string;
  readonly startNumber: string | null;
  readonly phase: 'SIGHTING' | 'MATCH';
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly seriesShotLimit: number | null;
  readonly recordedShots: number;
  readonly timedTargetProgramId: string | null;
  readonly exposureIndex: number | null;
}

/** Checks a captured or stored context and returns a frozen copy with its texts trimmed. */
export function copyLaneSignalContext(context: LaneSignalContext): LaneSignalContext {
  const seriesShotLimit = optionalPositiveInteger(context.seriesShotLimit, 'seriesShotLimit');
  const recordedShots = nonNegativeInteger(context.recordedShots, 'recordedShots');
  if (seriesShotLimit !== null && recordedShots > seriesShotLimit) {
    throw new Error('recordedShots cannot exceed seriesShotLimit');
  }

  const timedTargetProgramId = optionalText(context.timedTargetProgramId);
  const exposureIndex = optionalNonNegativeInteger(context.exposureIndex, 'exposureIndex');
  if (exposureIndex !== null && !timedTargetProgramId) {
    throw new Error('An exposure index requires a timed-target program');
  }

  return Object.freeze({
    competitionId: requiredText(context.competitionId, 'competitionId'),
    sessionId: requiredText(context.sessionId, 'sessionId'),
    participantId: requiredText(context.participantId, 'participantId'),
    participantName: requiredText(context.participantName, 'participantName'),
    startNumber: optionalText(context.startNumber),
    phase: signalPhase(context.phase),
    stageIndex: nonNegativeInteger(context.stageIndex, 'stageIndex'),
    seriesIndex: nonNegativeInteger(context.seriesIndex, 'seriesIndex'),
    seriesShotLimit,
    recordedShots,
    timedTargetProgramId,
    exposureIndex,
  });
}

/** The context columns of a Lane signal's event table. */
export interface LaneSignalContextColumns {
  competition_id: string;
  session_id: string;
  participant_id: string;
  participant_name: string;
  start_number: string | null;
  phase: LaneSignalContext['phase'];
  stage_index: number;
  series_index: number;
  series_shot_limit: number | null;
  recorded_shots: number;
  timed_target_program_id: string | null;
  exposure_index: number | null;
}

export function toLaneSignalContextColumns(context: LaneSignalContext): LaneSignalContextColumns {
  return {
    competition_id: context.competitionId,
    session_id: context.sessionId,
    participant_id: context.participantId,
    participant_name: context.participantName,
    start_number: context.startNumber,
    phase: context.phase,
    stage_index: context.stageIndex,
    series_index: context.seriesIndex,
    series_shot_limit: context.seriesShotLimit,
    recorded_shots: context.recordedShots,
    timed_target_program_id: context.timedTargetProgramId,
    exposure_index: context.exposureIndex,
  };
}

export function fromLaneSignalContextColumns(row: LaneSignalContextColumns): LaneSignalContext {
  return {
    competitionId: row.competition_id,
    sessionId: row.session_id,
    participantId: row.participant_id,
    participantName: row.participant_name,
    startNumber: row.start_number,
    phase: row.phase,
    stageIndex: row.stage_index,
    seriesIndex: row.series_index,
    seriesShotLimit: row.series_shot_limit,
    recordedShots: row.recorded_shots,
    timedTargetProgramId: row.timed_target_program_id,
    exposureIndex: row.exposure_index,
  };
}

function signalPhase(value: string): LaneSignalContext['phase'] {
  if (value !== 'SIGHTING' && value !== 'MATCH') throw new Error('phase must be SIGHTING or MATCH');
  return value;
}

function optionalPositiveInteger(value: number | null | undefined, name: string): number | null {
  if (value === null || value === undefined) return null;
  return positiveInteger(value, name);
}

function optionalNonNegativeInteger(value: number | null | undefined, name: string): number | null {
  if (value === null || value === undefined) return null;
  return nonNegativeInteger(value, name);
}
