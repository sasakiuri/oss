// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { RangeOfficerRequestPublisher } from '@/main/modules/mqtt/application/RangeOfficerRequestPublisher';
import type { RangeOfficerRequestService } from '@/main/modules/range-officer-request';
import { RangeOfficerRequestState } from '@/main/modules/range-officer-request';

import { createMockMqttClient } from '../../../../helpers/mockDependencies';

const laneId = '11111111-1111-4111-8111-111111111111';

describe('RangeOfficerRequestPublisher', () => {
  it('publishes active state retained on the Lane-owned topic', async () => {
    const mqtt = createMockMqttClient();
    const laneIdentity = { laneId: () => laneId };
    const state = RangeOfficerRequestState.request({
      requestId: '22222222-2222-4222-8222-222222222222',
      category: 'SCORING',
      message: 'Please inspect the score',
      requestedAt: new Date('2026-09-03T00:00:00.000Z'),
    });
    const service = { getState: vi.fn().mockReturnValue(state) } as unknown as RangeOfficerRequestService;

    await new RangeOfficerRequestPublisher(mqtt, laneIdentity, service).publishCurrentState();

    expect(mqtt.publish).toHaveBeenCalledWith(
      `saika/lane/${laneId}/range-officer/request`,
      expect.stringContaining('"status":"ACTIVE"'),
      { qos: 1, retain: true },
    );
  });

  it('does not publish while disconnected so reconnect can replay durable state', async () => {
    const mqtt = createMockMqttClient();
    mqtt.isConnected.mockReturnValue(false);
    const publisher = new RangeOfficerRequestPublisher(mqtt, { laneId: () => laneId }, {
      getState: vi.fn().mockReturnValue(null),
    } as unknown as RangeOfficerRequestService);

    await publisher.publishCurrentState();
    expect(mqtt.publish).not.toHaveBeenCalled();
  });
});
