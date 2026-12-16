// SPDX-License-Identifier: MIT
/** Publishes and persists the lane's retained athlete assignment. */

import {
  LaneAssignmentPayloadSchema,
  type Athlete,
  type LaneAssignmentPayload,
} from '@sasakiuri/saika-protocol/LaneAssignment';
import type { LaneScorePayload } from '@sasakiuri/saika-protocol/LaneScore';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { ILocalStorage } from '@/shared/storage/ILocalStorage';

const ASSIGNMENT_STORAGE_KEY = 'mqtt.assignment';
const originalKey = (competitionId: string, sessionId: string) => `mqtt.sourceAssignment:${competitionId}:${sessionId}`;

export function readRegisteredSessionAssignment(
  storage: ILocalStorage,
  competitionId: string,
  sessionId: string,
): LaneScorePayload['sourceAssignment'] {
  return storage.get<LaneScorePayload['sourceAssignment']>(originalKey(competitionId, sessionId));
}

export interface LaneAssignmentSnapshot {
  competitionId: string;
  athlete: Athlete | null;
  assignedAt: string | null;
}

export function readLaneAssignment(storage: ILocalStorage, competitionId?: string): LaneAssignmentSnapshot | null {
  const stored = storage.get<LaneAssignmentSnapshot>(ASSIGNMENT_STORAGE_KEY);
  if (!stored || (competitionId && stored.competitionId !== competitionId)) return null;
  return {
    competitionId: stored.competitionId,
    athlete: stored.athlete ? { ...stored.athlete } : null,
    assignedAt: stored.assignedAt,
  };
}

export class LaneAssignmentPublisher {
  constructor(
    private readonly mqttClient: IMqttClientService,
    private readonly storage: ILocalStorage,
    private readonly getLaneId: () => string,
    private readonly sessionAtRegistration?: (
      competitionId: string,
    ) => Promise<{ id: string; startedAt: Date; empty: boolean } | null>,
  ) {}

  async assign(competitionId: string, athlete: Athlete | null): Promise<LaneAssignmentPayload> {
    const stored: LaneAssignmentSnapshot = {
      competitionId,
      athlete,
      assignedAt: athlete ? new Date().toISOString() : null,
    };
    const session = await this.sessionAtRegistration?.(competitionId);
    if (!session) {
      this.storage.set(ASSIGNMENT_STORAGE_KEY, stored);
      return this.publish(stored);
    }
    const previous = readRegisteredSessionAssignment(this.storage, competitionId, session.id);
    const last = this.getCurrentAssignment(competitionId);
    const changed =
      last?.athlete &&
      last.athlete.id !== athlete?.id &&
      last.assignedAt &&
      Date.parse(last.assignedAt) <= session.startedAt.getTime();
    const updates: Record<string, unknown> = { [ASSIGNMENT_STORAGE_KEY]: stored };
    if (previous === undefined && !changed && athlete && session.empty) {
      updates[originalKey(competitionId, session.id)] = {
        participantId: athlete.id,
        assignedAt: stored.assignedAt,
        sessionStartedAt: session.startedAt.toISOString(),
        registeredSessionId: session.id,
      };
    } else if (changed || (previous && previous.participantId !== athlete?.id)) {
      updates[originalKey(competitionId, session.id)] = null;
    }
    this.storage.setMany(updates);
    return this.publish(stored);
  }

  async publishCurrentAssignment(competitionId: string): Promise<void> {
    const stored = this.storage.get<LaneAssignmentSnapshot>(ASSIGNMENT_STORAGE_KEY);
    if (!stored || stored.competitionId !== competitionId) return;
    await this.publish(stored);
  }

  /** Removes the retained assignment; assignments are published directly, so nothing is queued before it. */
  clear(competitionId: string, laneId: string): Promise<void> {
    return this.mqttClient.publish(mqttTopics.laneAssignment(competitionId, laneId), '', { qos: 1, retain: true });
  }

  clearStoredAssignment(competitionId: string): void {
    const stored = this.storage.get<LaneAssignmentSnapshot>(ASSIGNMENT_STORAGE_KEY);
    if (stored?.competitionId === competitionId) {
      this.storage.delete(ASSIGNMENT_STORAGE_KEY);
    }
  }

  getCurrentAssignment(competitionId?: string): LaneAssignmentSnapshot | null {
    return readLaneAssignment(this.storage, competitionId);
  }

  private async publish(stored: LaneAssignmentSnapshot): Promise<LaneAssignmentPayload> {
    const laneId = this.getLaneId();
    const payload = LaneAssignmentPayloadSchema.parse({
      competitionId: stored.competitionId,
      laneId,
      athlete: stored.athlete,
      assignedAt: stored.assignedAt,
      publishedAt: new Date().toISOString(),
    });
    const topic = mqttTopics.laneAssignment(stored.competitionId, laneId);
    await this.mqttClient.publish(topic, JSON.stringify(payload), { qos: 1, retain: true });
    return payload;
  }
}
