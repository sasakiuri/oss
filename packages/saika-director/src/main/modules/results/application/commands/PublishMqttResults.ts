// SPDX-License-Identifier: Apache-2.0
import { GetFiringPointAssignmentsByRelayToken, type RelayFiringPointAssignment } from '@/main/modules/championship';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { LaneAssignmentPayload } from '@sasakiuri/saika-protocol/LaneAssignment';
import type { LaneScorePayload } from '@sasakiuri/saika-protocol/LaneScore';
import type { CompetitionShotPayload } from '@sasakiuri/saika-protocol/Shots';

export interface PublishMqttResultLane {
  laneId: string;
  assignment: LaneAssignmentPayload | null;
  score: LaneScorePayload | null;
  shots: CompetitionShotPayload[];
}

export interface PublishMqttResultsCommand {
  competitionId: string;
  competitionTypeId: string;
  eventId: string;
  relayNumber: number;
  lanes: PublishMqttResultLane[];
}

export interface PublishResultsResponse {
  savedCount: number;
  errors: string[];
}

/** A publication that saved nothing because of one error. */
export function failure(message: string): PublishResultsResponse {
  return { savedCount: 0, errors: [message] };
}

export type AssignmentByParticipant = ReadonlyMap<string, RelayFiringPointAssignment>;

export async function relayAssignments(
  queryBus: QueryBus,
  command: PublishMqttResultsCommand,
  scope: 'FINAL' | 'QUALIFICATION',
): Promise<{ byParticipant: AssignmentByParticipant } | { refusal: PublishResultsResponse }> {
  const assignments = await queryBus.execute(GetFiringPointAssignmentsByRelayToken, {
    eventId: command.eventId,
    relayNumber: command.relayNumber,
  });
  if (scope === 'FINAL' && assignments.length !== command.lanes.length)
    return {
      refusal: failure(
        `Final relay has ${assignments.length} firing-point assignments, but ${command.lanes.length} Lane snapshots were supplied`,
      ),
    };
  if (scope === 'QUALIFICATION' && assignments.length === 0)
    return {
      refusal: failure(`Event ${command.eventId} relay ${command.relayNumber} has no firing-point assignments`),
    };
  return { byParticipant: new Map(assignments.map((assignment) => [assignment.participantId, assignment])) };
}
