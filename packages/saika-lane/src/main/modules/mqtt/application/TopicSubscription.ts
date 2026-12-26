// SPDX-License-Identifier: Apache-2.0
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

type MessageListener = Parameters<IMqttClientService['onMessage']>[0];

export interface TopicSubscriptionPolicy {
  /** Register the listener before SUBSCRIBE so a retained message delivered during SUBSCRIBE is not missed. */
  readonly listenBeforeSubscribe: boolean;
  /** Whether an UNSUBSCRIBE failure propagates while the client is still connected, or is always ignored. */
  readonly unsubscribeErrors: 'rethrow-while-connected' | 'ignore';
}

/** One QoS 1 subscription and its message listener, opened and closed together. */
export class TopicSubscription {
  private topic: string | null = null;
  private generation = 0;
  private removeListener: (() => void) | null = null;

  /** A new subscription to the same competition must not revive an earlier command. */
  competitionGuard() {
    const generation = this.generation;
    const isCurrent = () => generation === this.generation;
    return {
      isCurrent,
      assertStillJoined: () => {
        if (!isCurrent()) throw ErrorCatalog.createError('MQTT_NOT_IN_COMPETITION');
      },
    };
  }

  constructor(
    private readonly mqttClient: Pick<IMqttClientService, 'subscribe' | 'unsubscribe' | 'onMessage' | 'isConnected'>,
    private readonly policy: TopicSubscriptionPolicy,
  ) {}

  /**
   * Records the topic, then subscribes and registers the listener in the policy's order. A failed SUBSCRIBE keeps
   * the topic recorded so the next `close()` still unsubscribes it.
   */
  async open(topic: string, listener: MessageListener): Promise<void> {
    const generation = this.generation;
    this.topic = topic;
    if (this.policy.listenBeforeSubscribe) this.removeListener = this.mqttClient.onMessage(listener);
    await this.mqttClient.subscribe(topic, 1);
    if (generation === this.generation && !this.policy.listenBeforeSubscribe) {
      this.removeListener = this.mqttClient.onMessage(listener);
    }
  }

  /** Removes the listener, then unsubscribes; the topic stays recorded when a propagated UNSUBSCRIBE fails. */
  async close(): Promise<void> {
    const generation = ++this.generation;
    this.removeListener?.();
    this.removeListener = null;
    if (!this.topic) return;
    try {
      await this.mqttClient.unsubscribe(this.topic);
    } catch (error) {
      if (this.policy.unsubscribeErrors === 'rethrow-while-connected' && this.mqttClient.isConnected()) throw error;
      // Ignore when already disconnected.
    }
    if (generation === this.generation) this.topic = null;
  }
}
