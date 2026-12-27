// SPDX-License-Identifier: Apache-2.0
import { MQTT_SINGLE_LEVEL_WILDCARD, mqttTopicFilters, mqttTopics } from '@sasakiuri/saika-protocol/topics';

import type { IMqttTransport, MqttMessageHandler } from '../domain/IMqttTransport';

import type { DirectorMqttOptions } from './DirectorMqttTypes';

interface DirectorMqttConnectionCallbacks {
  onMessage: MqttMessageHandler;
  onSessionReset: () => void;
  onDisconnecting: () => void;
  onReady: () => void;
  onStateChanged: () => void;
  onError: (error: unknown) => void;
  onDebugLog: (message: string) => void;
}

const ANY = MQTT_SINGLE_LEVEL_WILDCARD;

/** Everything Lanes publish; competition topics include Director's own retained state and cue. */
const DIRECTOR_SUBSCRIPTIONS = [
  mqttTopicFilters.laneHardware(ANY),
  mqttTopics.laneSafetyState(ANY),
  mqttTopics.laneRangeOfficerRequest(ANY),
  mqttTopics.laneQualificationMalfunctionSignal(ANY),
  mqttTopics.laneEstComplaintSignal(ANY),
  mqttTopics.laneCommandAcknowledgement(ANY, ANY),
  mqttTopicFilters.competition(ANY),
] as const;

/** Owns broker readiness, subscription recovery and transport listener lifetime. */
export class DirectorMqttConnection {
  private connected = false;
  private currentBrokerUrl: string | null = null;
  private unsubscribeTransportEvents: Array<() => void> = [];
  private resubscribeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private transportConnectionEpoch = 0;

  constructor(
    private readonly transport: IMqttTransport,
    private readonly options: Pick<DirectorMqttOptions, 'directorId' | 'credentials' | 'resubscribeRetryMs'>,
    private readonly callbacks: DirectorMqttConnectionCallbacks,
  ) {}

  get ready(): boolean {
    return this.connected;
  }

  get brokerUrl(): string | null {
    return this.currentBrokerUrl;
  }

  isConnected(): boolean {
    return this.connected && this.transport.isConnected();
  }

  assertConnected(): void {
    if (!this.isConnected()) throw new Error('MQTT client is not connected');
  }

  async connect(brokerUrl: string): Promise<void> {
    if (this.connected && this.transport.isConnected() && this.currentBrokerUrl === brokerUrl) return;
    const connectionEpoch = this.beginTransition();
    if (this.transport.isConnected()) {
      await this.closeTransport(connectionEpoch);
      if (connectionEpoch !== this.transportConnectionEpoch) throw new Error('MQTT connection changed during switch');
    }
    this.callbacks.onSessionReset();
    this.currentBrokerUrl = brokerUrl;
    try {
      await this.transport.connect(
        brokerUrl,
        `${this.options.directorId}-${crypto.randomUUID()}`,
        this.options.credentials,
      );
      this.assertCurrentConnection(connectionEpoch);
      this.bindTransportEvents();
      await this.subscribeAsDirector(connectionEpoch);
      this.assertCurrentConnection(connectionEpoch);
      this.connected = true;
      this.callbacks.onReady();
      this.callbacks.onDebugLog(`Connected to ${sanitizeBrokerUrl(brokerUrl)}`);
      this.callbacks.onStateChanged();
    } catch (error) {
      // A reconnect or an explicit replacement now owns the transport and its listeners.
      if (connectionEpoch !== this.transportConnectionEpoch) throw error;
      this.unbindTransportEvents();
      await this.transport.disconnect().catch(() => undefined);
      if (connectionEpoch !== this.transportConnectionEpoch) throw error;
      this.connected = false;
      this.currentBrokerUrl = null;
      this.callbacks.onSessionReset();
      throw error;
    }
  }

  disconnect(): Promise<void> {
    return this.closeTransport(this.beginTransition());
  }

  private beginTransition(): number {
    const connectionEpoch = ++this.transportConnectionEpoch;
    this.connected = false;
    this.clearResubscribeRetryTimer();
    this.unbindTransportEvents();
    return connectionEpoch;
  }

  private async closeTransport(connectionEpoch: number): Promise<void> {
    this.callbacks.onDisconnecting();
    try {
      await this.transport.disconnect();
      if (connectionEpoch === this.transportConnectionEpoch) this.callbacks.onDebugLog('Disconnected from MQTT broker');
    } finally {
      if (connectionEpoch === this.transportConnectionEpoch) this.callbacks.onStateChanged();
    }
  }

  private unbindTransportEvents(): void {
    this.unsubscribeTransportEvents.splice(0).forEach((unsubscribe) => unsubscribe());
  }

  private bindTransportEvents(): void {
    this.unsubscribeTransportEvents.push(
      this.transport.onMessage((topic, payload) => this.callbacks.onMessage(topic, payload)),
      this.transport.onConnected(() => {
        const connectionEpoch = ++this.transportConnectionEpoch;
        this.clearResubscribeRetryTimer();
        this.connected = false;
        this.callbacks.onSessionReset();
        this.callbacks.onStateChanged();
        void this.restoreSubscriptionsAfterReconnect(connectionEpoch);
      }),
      this.transport.onDisconnected(() => {
        this.transportConnectionEpoch += 1;
        this.clearResubscribeRetryTimer();
        this.connected = false;
        this.callbacks.onStateChanged();
      }),
      this.transport.onError((error) => this.callbacks.onError(error)),
    );
  }

  private async restoreSubscriptionsAfterReconnect(connectionEpoch: number, reportError = true): Promise<void> {
    try {
      await this.subscribeAsDirector(connectionEpoch);
      if (connectionEpoch !== this.transportConnectionEpoch || !this.transport.isConnected()) return;
      this.connected = true;
      this.callbacks.onReady();
      this.callbacks.onDebugLog('MQTT subscriptions restored after reconnect');
      this.callbacks.onStateChanged();
    } catch (error) {
      if (connectionEpoch !== this.transportConnectionEpoch) return;
      this.connected = false;
      this.callbacks.onStateChanged();
      if (reportError) this.callbacks.onError(error);
      this.clearResubscribeRetryTimer();
      this.resubscribeRetryTimer = setTimeout(() => {
        this.resubscribeRetryTimer = null;
        if (connectionEpoch !== this.transportConnectionEpoch || !this.transport.isConnected()) return;
        void this.restoreSubscriptionsAfterReconnect(connectionEpoch, false);
      }, this.options.resubscribeRetryMs ?? 1_000);
    }
  }

  private assertCurrentConnection(connectionEpoch: number): void {
    if (connectionEpoch !== this.transportConnectionEpoch || !this.transport.isConnected()) {
      throw new Error('MQTT connection changed while establishing subscriptions');
    }
  }

  private async subscribeAsDirector(connectionEpoch: number): Promise<void> {
    for (const topic of DIRECTOR_SUBSCRIPTIONS) {
      this.assertCurrentConnection(connectionEpoch);
      await this.transport.subscribe(topic, 1);
    }
  }

  private clearResubscribeRetryTimer(): void {
    if (this.resubscribeRetryTimer) {
      clearTimeout(this.resubscribeRetryTimer);
      this.resubscribeRetryTimer = null;
    }
  }
}

export function sanitizeBrokerUrl(brokerUrl: string): string {
  return brokerUrl.replace(/^(mqtts?:\/\/)[^@/]+@/, '$1***@');
}
