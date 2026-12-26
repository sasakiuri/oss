// SPDX-License-Identifier: Apache-2.0
/** Publishes the lane's retained athlete assignment. */

import { LaneAssignmentPayloadSchema } from '@sasakiuri/saika-protocol/LaneAssignment';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

import type {
  ILaneAssignmentPublication,
  ILaneAssignmentReader,
  LaneAssignmentSnapshot,
} from '@/main/modules/lane-assignment';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';

export class LaneAssignmentPublisher implements ILaneAssignmentPublication {
  constructor(
    private readonly mqttClient: IMqttClientService,
    private readonly assignments: Pick<ILaneAssignmentReader, 'current'>,
    private readonly laneIdentity: Pick<LaneIdentity, 'laneId'>,
  ) {}

  async publish(assignment: LaneAssignmentSnapshot): Promise<void> {
    const laneId = this.laneIdentity.laneId();
    const payload = LaneAssignmentPayloadSchema.parse({
      competitionId: assignment.competitionId,
      laneId,
      athlete: assignment.athlete,
      assignedAt: assignment.assignedAt,
      publishedAt: new Date().toISOString(),
    });
    const topic = mqttTopics.laneAssignment(assignment.competitionId, laneId);
    await this.mqttClient.publish(topic, JSON.stringify(payload), { qos: 1, retain: true });
  }

  async publishCurrentAssignment(competitionId: string): Promise<void> {
    const assignment = this.assignments.current(competitionId);
    if (!assignment) return;
    await this.publish(assignment);
  }

  /** Removes the retained assignment; assignments are published directly, so nothing is queued before it. */
  clear(competitionId: string, laneId: string): Promise<void> {
    return this.mqttClient.publish(mqttTopics.laneAssignment(competitionId, laneId), '', { qos: 1, retain: true });
  }
}
