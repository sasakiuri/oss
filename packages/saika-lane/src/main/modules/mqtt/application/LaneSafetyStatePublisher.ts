// SPDX-License-Identifier: Apache-2.0

import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import type { LaneSafetyStatePayload } from '@sasakiuri/saika-protocol/LaneState';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

import { currentLaneSafetyState, type ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

import type { IMqttClientService } from '../domain/IMqttClientService';

/** Publishes the durable safety latch independently of competition membership. */
export class LaneSafetyStatePublisher {
  private readonly publications = new SerialQueue();

  constructor(
    private readonly mqttClient: IMqttClientService,
    eventBus: IEventBus,
    private readonly laneIdentity: Pick<LaneIdentity, 'laneId'>,
    private readonly safetyStopControl: ILaneSafetyStopControl,
  ) {
    eventBus.on('SafetyStopChanged', () => {
      void this.publishCurrentState().catch((error: unknown) => this.logPublishError(error));
    });
  }

  publishCurrentState(): Promise<void> {
    return this.publications.run(() => this.publishCurrentStateNow());
  }

  private async publishCurrentStateNow(): Promise<void> {
    const state = currentLaneSafetyState(this.safetyStopControl);
    // The retained topic carries recorded states only; Director sees the missing STOP in the command ACK.
    if (!this.mqttClient.isConnected() || state.status === 'STOP_REQUEST_UNRECORDED') return;
    const laneId = this.laneIdentity.laneId();
    const payload = {
      laneId,
      ...state,
      status: state.status,
      publishedAt: new Date().toISOString(),
    } satisfies LaneSafetyStatePayload;
    await this.mqttClient.publish(mqttTopics.laneSafetyState(laneId), JSON.stringify(payload), {
      qos: 1,
      retain: true,
    });
  }

  private logPublishError(error: unknown): void {
    getLogger().error('[LaneSafetyStatePublisher] Failed to publish state', 'mqtt', {
      error: errorMessage(error),
    });
  }
}
