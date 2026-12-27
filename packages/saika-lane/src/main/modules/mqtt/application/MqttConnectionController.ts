// SPDX-License-Identifier: Apache-2.0
import { MqttConnectCancelled, type IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import { sanitizeBrokerUrl } from '@/main/modules/mqtt/domain/sanitizeBrokerUrl';
import type { IAppSettingsStore } from '@/main/modules/settings/application/IAppSettingsStore';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { ConnectMqttInput } from '@/shared/ipc/contracts';
import type { MqttSettings, MqttStatus } from '@/shared/ipc/contracts/mqtt.contract';

import type { LaneTier1CommandHandler } from './commands/LaneTier1CommandHandler';
import type { HardwareStatePublisher } from './HardwareStatePublisher';
import { isCompetitionTopic, type RetainedTopic } from './RetainedTopic';
import type { RetainPublisher } from './RetainPublisher';

export interface MqttConnectionControllerDeps {
  mqttClient: IMqttClientService;
  settingsStore: Pick<IAppSettingsStore, 'getMqttSettings' | 'saveMqttSettings'>;
  laneIdentity: Pick<LaneIdentity, 'laneId'>;
  eventBus: IEventBus;
  isReady: () => boolean;
  credentials: { username: string; password: string } | undefined;
  hardwarePublisher: Pick<
    HardwareStatePublisher,
    | 'getWillPayload'
    | 'getWillTopic'
    | 'publishOfflineState'
    | 'publishState'
    | 'resumePublishing'
    | 'setRuntimeLaneAlias'
    | 'startHeartbeat'
    | 'stopHeartbeat'
  >;
  /**
   * Published in list order on connect: `lane` topics, then once startup is READY the `ready` topics and the
   * competition topics that publish on connect.
   */
  retainedTopics: readonly RetainedTopic[];
  tier1Handler: Pick<LaneTier1CommandHandler, 'subscribe' | 'unsubscribe'>;
  retainPublisher: Pick<RetainPublisher, 'registerCallbacks' | 'recordManualDisconnect' | 'republish'>;
}

/** Owns the broker connection: connect, READY reconciliation, disconnect and the last connection error. */
export class MqttConnectionController {
  private lastConnectError: string | null = null;
  // An established client still owns its replay window while MQTT.js reconnects the socket.
  private clientState: 'idle' | 'connecting' | { readonly brokerUrl: string; readonly laneId: string } = 'idle';
  private inFlightDisconnect: Promise<void> | null = null;
  private inFlightConnect: { key: string; promise: Promise<void>; includesReady: boolean } | null = null;

  constructor(private readonly deps: MqttConnectionControllerDeps) {}

  /** Joins an identical in-flight connection and queues a different one behind it. */
  connect(input: ConnectMqttInput): Promise<void> {
    if (!sanitizeBrokerUrl(input.brokerUrl)) return Promise.reject(new Error('Invalid MQTT broker URL'));
    const normalized = {
      brokerUrl: input.brokerUrl,
      laneAlias: input.laneAlias ?? this.deps.settingsStore.getMqttSettings().laneAlias,
      autoConnect: input.autoConnect ?? false,
    };
    if (this.inFlightDisconnect) return this.inFlightDisconnect.then(() => this.connect(normalized));
    const key = JSON.stringify(normalized);
    if (this.inFlightConnect) {
      if (this.inFlightConnect.key === key) return this.inFlightConnect.promise;
      return this.inFlightConnect.promise.catch(() => undefined).then(() => this.connect(normalized));
    }
    const promise = this.connectNow(normalized).finally(() => {
      this.inFlightConnect = null;
    });
    this.inFlightConnect = { key, promise, includesReady: false };
    return promise;
  }

  /** On READY, republishes over an open connection or starts the saved automatic connection. */
  async afterReady(): Promise<void> {
    if (this.inFlightDisconnect) return;
    const { mqttClient, settingsStore, retainPublisher } = this.deps;
    const client = this.clientState;
    if (typeof client === 'string') {
      // A manual handshake will publish the restored competition when it opens.
      if (this.inFlightConnect) return this.inFlightConnect.promise;
      const settings = settingsStore.getMqttSettings();
      if (settings.enabled && settings.autoConnect) await this.connect(settings);
      return;
    }

    // A publication started before READY may have skipped the competition topics.
    const opening = this.inFlightConnect;
    if (opening) {
      await opening.promise;
      if (opening.includesReady) return;
    }
    const current = () => this.clientState === client && !this.inFlightDisconnect && mqttClient.isConnected();
    if (!current()) return;
    try {
      await retainPublisher.republish();
    } catch (error) {
      if (!current()) return;
      this.lastConnectError = errorMessage(error);
      this.emitConnected(client.laneId, client.brokerUrl, this.lastConnectError);
      throw error;
    }
    if (!current()) return;
    this.lastConnectError = null;
    this.emitConnected(client.laneId, client.brokerUrl);
  }

  disconnect(): Promise<void> {
    if (this.inFlightDisconnect) return this.inFlightDisconnect;
    // Only a pending handshake can be cancelled directly. A broker switch
    // must finish closing the previous session before another teardown runs.
    const connecting = this.inFlightConnect?.promise;
    const awaitingBroker = this.clientState === 'connecting' && !this.deps.mqttClient.isConnected();
    const result =
      connecting && !awaitingBroker
        ? connecting.then(
            () => this.disconnectNow(),
            // A failed setup already closed the socket and announced its error.
            () => undefined,
          )
        : this.disconnectNow();
    const promise = result.finally(() => {
      this.inFlightDisconnect = null;
    });
    this.inFlightDisconnect = promise;
    return promise;
  }

  private async disconnectNow(announce = true): Promise<void> {
    try {
      await this.closeConnection();
    } catch (error) {
      this.lastConnectError = errorMessage(error);
      this.emitDisconnected(this.lastConnectError);
      throw error;
    }
    this.lastConnectError = null;
    if (announce) this.emitDisconnected();
  }

  /** Complete every teardown step and report the first error to the operator. */
  private async closeConnection(): Promise<void> {
    this.clientState = 'idle';
    const { hardwarePublisher, tier1Handler, mqttClient, retainPublisher } = this.deps;
    const failures: unknown[] = [];
    const attempt = async (step: () => void | Promise<void>) => {
      try {
        await step();
        return true;
      } catch (error) {
        failures.push(error);
        return false;
      }
    };
    await attempt(() => hardwarePublisher.stopHeartbeat());
    // A graceful MQTT DISCONNECT suppresses the Will. Fall back to the Will on a failed publish.
    const offline = await attempt(() => hardwarePublisher.publishOfflineState());
    await attempt(() => tier1Handler.unsubscribe());
    // The socket may have closed during unsubscribe. The registered destination still identifies the broker.
    await attempt(() => retainPublisher.recordManualDisconnect());
    await attempt(() => mqttClient.disconnect(!offline));
    if (failures.length > 0) throw failures[0];
  }

  private emitDisconnected(reason?: string): void {
    this.deps.eventBus.emit({
      type: 'MqttDisconnected',
      timestamp: Date.now(),
      aggregateId: '',
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  status(): MqttStatus {
    const client = typeof this.clientState === 'object' ? this.clientState : null;

    return {
      status: this.deps.mqttClient.isConnected() ? 'connected' : 'disconnected',
      brokerUrl: sanitizeBrokerUrl(client?.brokerUrl ?? this.deps.settingsStore.getMqttSettings().brokerUrl),
      laneId: client?.laneId ?? this.deps.laneIdentity.laneId(),
      ...(this.lastConnectError ? { error: this.lastConnectError } : {}),
    };
  }

  private async connectNow(input: { brokerUrl: string; laneAlias?: string; autoConnect: boolean }): Promise<void> {
    const {
      mqttClient,
      settingsStore,
      laneIdentity,
      hardwarePublisher,
      retainedTopics,
      tier1Handler,
      retainPublisher,
    } = this.deps;
    const logger = getLogger();
    const currentLaneId = laneIdentity.laneId();
    const savedSettings = settingsStore.getMqttSettings();
    const laneAlias = input.laneAlias ?? savedSettings?.laneAlias ?? '';

    if (typeof this.clientState === 'object' || mqttClient.isConnected()) await this.disconnectNow(false);

    try {
      // Set Will message on MqttClientService before connecting; without a Lane ID there is no topic to leave it on.
      hardwarePublisher.setRuntimeLaneAlias(laneAlias);
      const willTopic = hardwarePublisher.getWillTopic();
      if (willTopic !== null) mqttClient.setWill(willTopic, hardwarePublisher.getWillPayload(), 1, true);
      else mqttClient.clearWill();

      this.clientState = 'connecting';
      await mqttClient.connect({
        brokerUrl: input.brokerUrl,
        clientId: `saika-lane-${currentLaneId}`,
        ...(this.deps.credentials ? { credentials: this.deps.credentials } : {}),
      });

      // Register reconnect callbacks (must be after connect so onConnect/onDisconnect work)
      this.clientState = { brokerUrl: input.brokerUrl, laneId: currentLaneId };
      retainPublisher.registerCallbacks(true, this.clientState);

      // Publish initial state; the retained republish below publishes it again.
      hardwarePublisher.resumePublishing();
      hardwarePublisher.publishState();
      for (const topic of retainedTopics) if (topic.scope === 'lane') await topic.publish();
      if (this.deps.isReady()) {
        for (const topic of retainedTopics) {
          if (topic.scope === 'ready') await topic.publish();
          else if (isCompetitionTopic(topic) && topic.publishOnConnect) await topic.publishOnConnect();
        }
      }
      hardwarePublisher.startHeartbeat();

      // Subscribe to Tier1 commands
      await tier1Handler.subscribe();

      // Save settings if autoConnect requested
      if (input.autoConnect) {
        const settings: MqttSettings = {
          enabled: true,
          brokerUrl: input.brokerUrl,
          laneAlias,
          autoConnect: true,
          laneId: currentLaneId,
        };
        settingsStore.saveMqttSettings(settings);
        hardwarePublisher.setRuntimeLaneAlias(null);
      }

      if (this.inFlightConnect) this.inFlightConnect.includesReady = this.deps.isReady();
      await retainPublisher.republish();
      this.lastConnectError = null;
      // Emit MqttConnected event for ContractEventForwarder
      this.emitConnected(currentLaneId, input.brokerUrl);

      logger.info(`[MQTT Module] Connected to ${sanitizeBrokerUrl(input.brokerUrl)}`, 'mqtt');
    } catch (error) {
      if (error instanceof Error && error.cause instanceof MqttConnectCancelled) throw error;
      this.lastConnectError = errorMessage(error);
      await this.closeConnection().catch(() => undefined);
      this.emitDisconnected(this.lastConnectError);
      throw error;
    }
  }

  private emitConnected(laneId: string, brokerUrl: string, error?: string): void {
    this.deps.eventBus.emit({
      type: 'MqttConnected',
      timestamp: Date.now(),
      aggregateId: laneId,
      brokerUrl: sanitizeBrokerUrl(brokerUrl),
      laneId,
      ...(error !== undefined ? { error } : {}),
    });
  }
}
