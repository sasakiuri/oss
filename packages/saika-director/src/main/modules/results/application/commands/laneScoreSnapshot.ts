// SPDX-License-Identifier: Apache-2.0
import { compareUtcInstants } from '@/main/domain/compareUtcInstants';
import type { CompetitionTypeDefinition } from '@/shared/competitionTypes';
import type { LaneScorePayload } from '@sasakiuri/saika-protocol/LaneScore';

import type { PublishMqttResultLane } from './PublishMqttResults';

/** The Lane's athlete and score when the Lane reports them for this competition, else null. */
export function laneSnapshotFor(lane: PublishMqttResultLane, competitionId: string) {
  return {
    athlete: lane.assignment?.competitionId === competitionId ? lane.assignment.athlete : null,
    score: lane.score?.competitionId === competitionId ? lane.score : null,
  };
}

/** A Lane's assignment and score must describe one return, including any original session evidence. */
export function laneSourceRefusal(
  lane: PublishMqttResultLane,
  score: LaneScorePayload,
  participantId: string,
): string | null {
  if (lane.assignment?.laneId !== lane.laneId || score.laneId !== lane.laneId) {
    return `Source Lane does not match the return for Lane ${lane.laneId}`;
  }
  const source = score.sourceAssignment;
  // Legacy returns omit this field. An explicit null means Lane could not verify the original athlete.
  if (source === undefined) return null;
  if (source === null) return `Unverified source assignment for archived session ${score.sessionId}`;
  const sessionMatches =
    source.registeredSessionId === undefined
      ? compareUtcInstants(source.assignedAt, source.sessionStartedAt) < 0
      : source.registeredSessionId === score.sessionId;
  const existedAtPublication =
    compareUtcInstants(source.assignedAt, score.publishedAt) <= 0 &&
    compareUtcInstants(source.sessionStartedAt, score.publishedAt) <= 0;
  if (source.participantId !== participantId || !sessionMatches || !existedAtPublication) {
    return `Original session ${score.sessionId} does not identify participant ${participantId} for this return`;
  }
  return null;
}

/** Returns the Lane scoring mode that the competition type's precision requires. */
export function expectedScoreMode(definition: CompetitionTypeDefinition): LaneScorePayload['acc'] {
  return definition.scoring.precision === 0 ? 'RING' : 'DECIMAL';
}

/** The MQTT schema checks projection arithmetic, while the event selects the rule and hit threshold. */
export function matchesResultProjection(definition: CompetitionTypeDefinition, score: LaneScorePayload): boolean {
  const expected = definition.resultProjection;
  const actual = score.resultProjection;
  return actual?.hitThresholdX10 === expected?.hitThresholdX10 && actual?.ruleReference === expected?.ruleReference;
}

/** Returns the snapshot's shot values in stage and series order. */
export function flattenShots(score: LaneScorePayload): number[] {
  return [...score.stages]
    .sort((left, right) => left.stageIndex - right.stageIndex)
    .flatMap((stage) =>
      [...stage.series]
        .sort((left, right) => left.seriesIndex - right.seriesIndex)
        .flatMap((series) => series.shots.map((shot) => shot / 10)),
    );
}

/** Adds score values and rounds the sum to tenths, the precision that scores are kept in. */
export function sumShots(values: readonly number[]): number {
  return Math.round(values.reduce((total, value) => total + value, 0) * 10) / 10;
}
