// SPDX-License-Identifier: Apache-2.0
/** Publishes raw shot events at QoS 1 without retention. */

import type { RawShotPayload } from '@sasakiuri/saika-protocol/Shots';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { ShotRecordedEvent } from '@/main/shared-infra/events/coreEvents';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

import { toShotMqttEvidencePayload } from './ShotMqttPayloadMapper';

export class RawShotPublisher {
  private readonly mqttClient: IMqttClientService;
  private readonly laneIdentity: Pick<LaneIdentity, 'laneId'>;

  constructor(mqttClient: IMqttClientService, eventBus: IEventBus, laneIdentity: Pick<LaneIdentity, 'laneId'>) {
    this.mqttClient = mqttClient;
    this.laneIdentity = laneIdentity;

    eventBus.on('ShotRecorded', (event: ShotRecordedEvent) => {
      this.publishShot(event);
    });
  }

  private publishShot(event: ShotRecordedEvent): void {
    if (!this.mqttClient.isConnected()) {
      return;
    }

    const laneId = this.laneIdentity.laneId();
    const shot = event.shot;

    const payload = JSON.stringify({
      laneId,
      shotId: shot.id,
      x: shot.impactPoint?.x ?? null,
      y: shot.impactPoint?.y ?? null,
      ...toShotMqttEvidencePayload(shot),
      innerTen: shot.innerTen,
      mode: shot.mode.value,
      timestamp: shot.timestamp.toISOString(),
    } satisfies RawShotPayload);

    const topic = mqttTopics.laneHardwareShot(laneId);

    this.mqttClient.publish(topic, payload, { qos: 1, retain: false }).catch((err: unknown) => {
      const logger = getLogger();
      logger.error('[RawShotPublisher] Failed to publish shot', 'mqtt', {
        error: errorMessage(err),
      });
    });
  }
}
