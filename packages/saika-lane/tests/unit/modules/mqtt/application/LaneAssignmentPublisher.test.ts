// SPDX-License-Identifier: Apache-2.0
import type { LaneAssignmentPayload } from '@sasakiuri/saika-protocol/LaneAssignment';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LaneAssignments } from '@/main/modules/lane-assignment';
import { StoredLaneAssignment } from '@/main/modules/lane-assignment/infra/StoredLaneAssignment';
import { LaneAssignmentPublisher } from '@/main/modules/mqtt/application/LaneAssignmentPublisher';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';

import { createMockStorage } from '../../../../helpers/mockDependencies';

const COMPETITION_ID = 'b2222222-2222-4222-a222-222222222222';
const LANE_ID = 'a1111111-1111-4111-a111-111111111111';

describe('LaneAssignmentPublisher', () => {
  let mqttClient: IMqttClientService;
  let storage: ReturnType<typeof createMockStorage>;
  let assignments: LaneAssignments;
  let publisher: LaneAssignmentPublisher;

  const publishedPayload = (): LaneAssignmentPayload =>
    JSON.parse(vi.mocked(mqttClient.publish).mock.lastCall![1] as string);

  beforeEach(() => {
    mqttClient = {
      connectionScope: Symbol(),
      connect: vi.fn(),
      disconnect: vi.fn(),
      publish: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
      setWill: vi.fn(),
      clearWill: vi.fn(),
      onMessage: vi.fn(),
      onConnect: vi.fn(),
      onDisconnect: vi.fn(),
      isConnected: vi.fn().mockReturnValue(true),
    };
    storage = createMockStorage();
    assignments = new LaneAssignments(new StoredLaneAssignment(storage), async () => null);
    publisher = new LaneAssignmentPublisher(mqttClient, assignments, { laneId: () => LANE_ID });
    assignments.publishWith(publisher);
  });

  it('persists and publishes an assignment as retained state', async () => {
    const athlete = { startNumber: 12, id: 'athlete-12', name: 'Test Athlete' };

    await assignments.assign(COMPETITION_ID, athlete);

    const result = publishedPayload();
    expect(result).toMatchObject({ competitionId: COMPETITION_ID, laneId: LANE_ID, athlete });
    expect(result.assignedAt).not.toBeNull();
    expect(storage.set).toHaveBeenCalledWith(
      'mqtt.assignment',
      expect.objectContaining({ competitionId: COMPETITION_ID, athlete }),
    );
    expect(mqttClient.publish).toHaveBeenCalledWith(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/assignment`,
      expect.any(String),
      { qos: 1, retain: true },
    );
  });

  it('publishes null with assignedAt null when unassigning', async () => {
    await assignments.assign(COMPETITION_ID, null);

    const result = publishedPayload();
    expect(result.athlete).toBeNull();
    expect(result.assignedAt).toBeNull();
  });

  it('re-publishes the persisted assignment after reconnect', async () => {
    await assignments.assign(COMPETITION_ID, { startNumber: 1, id: 'athlete-1', name: 'Athlete' });
    vi.mocked(mqttClient.publish).mockClear();

    await publisher.publishCurrentAssignment(COMPETITION_ID);

    expect(mqttClient.publish).toHaveBeenCalledOnce();
    await publisher.publishCurrentAssignment('different-competition');
    expect(mqttClient.publish).toHaveBeenCalledOnce();
  });
});
