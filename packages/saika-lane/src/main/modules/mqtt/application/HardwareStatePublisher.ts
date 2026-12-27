// SPDX-License-Identifier: Apache-2.0
/** Publishes connection changes and a hardware heartbeat every 60 seconds. */

import type { HardwareStatePayload } from '@sasakiuri/saika-protocol/LaneState';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { ConnectionEstablishedEvent, ConnectionLostEvent } from '@/main/shared-infra/events/coreEvents';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

type HardwareConnectionState = HardwareStatePayload['connection'];
type LaneRuntimeCapabilities = NonNullable<HardwareStatePayload['capabilities']>;

export class HardwareStatePublisher {
  private readonly mqttClient: IMqttClientService;
  private readonly laneIdentity: Pick<LaneIdentity, 'laneId' | 'laneAlias'>;
  private readonly appVersion: string;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private currentState: HardwareConnectionState = { status: 'disconnected' };
  private publishingEnabled = true;
  private runtimeLaneAlias: string | null = null;

  constructor(
    mqttClient: IMqttClientService,
    eventBus: IEventBus,
    laneIdentity: Pick<LaneIdentity, 'laneId' | 'laneAlias'>,
    appVersion: string,
    private readonly capabilities?: LaneRuntimeCapabilities | (() => LaneRuntimeCapabilities),
  ) {
    this.mqttClient = mqttClient;
    this.laneIdentity = laneIdentity;
    this.appVersion = appVersion;

    eventBus.on('ConnectionEstablished', (event: ConnectionEstablishedEvent) => {
      this.currentState = {
        status: 'connected',
        manufacturer: event.manufacturer.value,
        deviceId: event.deviceId,
        portPath: event.portPath,
        connectionId: event.aggregateId,
      };
      this.publishState();
    });

    eventBus.on('ConnectionLost', (event: ConnectionLostEvent) => {
      if (this.currentState.status === 'connected' && this.currentState.connectionId !== event.aggregateId) return;
      this.currentState = { status: 'disconnected' };
      this.publishState();
    });
  }

  /** The retained hardware topic, or null until settings give this Lane its ID. */
  private getTopic(): string | null {
    const laneId = this.getLaneId();
    return laneId ? mqttTopics.laneHardwareState(laneId) : null;
  }

  private getLaneId(): string {
    return this.laneIdentity.laneId();
  }

  private getLaneAlias(): string {
    if (this.runtimeLaneAlias !== null) return this.runtimeLaneAlias;
    return this.laneIdentity.laneAlias() ?? '';
  }

  setRuntimeLaneAlias(laneAlias: string | null): void {
    this.runtimeLaneAlias = laneAlias;
  }

  private buildPayload(connection: HardwareConnectionState = this.currentState): string {
    const capabilities = typeof this.capabilities === 'function' ? this.capabilities() : this.capabilities;
    return JSON.stringify({
      laneId: this.getLaneId(),
      laneAlias: this.getLaneAlias(),
      connection,
      appVersion: this.appVersion,
      ...(capabilities ? { capabilities } : {}),
      publishedAt: new Date().toISOString(),
    } satisfies HardwareStatePayload);
  }

  /** Publishes the current state; without a Lane ID it waits for the next change or heartbeat after the ID is set. */
  publishState(): void {
    const topic = this.getTopic();
    if (!this.publishingEnabled || topic === null || !this.mqttClient.isConnected()) {
      return;
    }

    const payload = this.buildPayload();

    this.mqttClient.publish(topic, payload, { qos: 1, retain: true }).catch((err: unknown) => {
      const logger = getLogger();
      logger.error('[HardwareStatePublisher] Failed to publish state', 'mqtt', {
        error: errorMessage(err),
      });
    });
  }

  async publishOfflineState(): Promise<void> {
    this.publishingEnabled = false;
    const topic = this.getTopic();
    if (topic === null || !this.mqttClient.isConnected()) return;

    try {
      await this.mqttClient.publish(topic, this.buildPayload({ status: 'offline' }), {
        qos: 1,
        retain: true,
      });
    } catch (error) {
      this.publishingEnabled = true;
      throw error;
    }
  }

  resumePublishing(): void {
    this.publishingEnabled = true;
  }

  startHeartbeat(intervalMs: number = 60_000): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      this.publishState();
    }, intervalMs);
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** The topic for the broker's offline will, or null while this Lane has no ID to leave one under. */
  getWillTopic(): string | null {
    return this.getTopic();
  }

  getWillPayload(): string {
    return this.buildPayload({ status: 'offline' });
  }
}
