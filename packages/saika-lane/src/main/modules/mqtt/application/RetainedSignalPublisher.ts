// SPDX-License-Identifier: Apache-2.0
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';

import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';

import type { IMqttClientService } from '../domain/IMqttClientService';

/**
 * Publishes the current state of a Lane-owned signal retained on its Lane topic, one publication
 * at a time. While disconnected it publishes nothing; the reconnect republish sends the durable state.
 */
export class RetainedSignalPublisher {
  private readonly publications = new SerialQueue();

  constructor(
    private readonly mqttClient: IMqttClientService,
    private readonly laneIdentity: Pick<LaneIdentity, 'laneId'>,
    private readonly topicOf: (laneId: string) => string,
    private readonly payloadOf: (laneId: string) => object,
  ) {}

  publishCurrentState(): Promise<void> {
    return this.publications.run(() => this.publishCurrentStateNow());
  }

  private async publishCurrentStateNow(): Promise<void> {
    if (!this.mqttClient.isConnected()) return;
    const laneId = this.laneIdentity.laneId();
    const payload = this.payloadOf(laneId);
    await this.mqttClient.publish(this.topicOf(laneId), JSON.stringify(payload), { qos: 1, retain: true });
  }
}
