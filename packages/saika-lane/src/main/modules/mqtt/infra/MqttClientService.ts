// SPDX-License-Identifier: Apache-2.0
import { parseMqttEndpoint } from '@sasakiuri/saika-protocol/mqtt-endpoint';
import mqtt from 'mqtt';

import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { getLogger } from '@/main/shared-infra/logging/createLogger';

import {
  MqttConnectCancelled,
  type IMqttClientService,
  type MqttConnectOptions,
  type MqttPublishOptions,
} from '../domain/IMqttClientService';

export class MqttClientService implements IMqttClientService {
  private client: mqtt.MqttClient | null = null;
  private scope = Symbol();
  private readonly disposers = new Set<() => void>();
  private cancelPending: (() => Promise<void>) | null = null;
  private pendingWill: {
    topic: string;
    payload: string;
    qos: 0 | 1 | 2;
    retain: boolean;
  } | null = null;

  constructor(private readonly operationTimeoutMs = 10_000) {}

  get connectionScope(): symbol | null {
    return this.client ? this.scope : null;
  }

  async connect(options: MqttConnectOptions): Promise<void> {
    const sanitizedUrl = options.brokerUrl;
    const endpoint = parseMqttEndpoint(sanitizedUrl);
    if (!endpoint) throw ErrorCatalog.createError('MQTT_CONNECTION_FAILED', { brokerUrl: 'Invalid MQTT broker URL' });
    if (this.client) await this.disconnect();

    const attempt: Promise<void> = new Promise<void>((resolve, reject) => {
      const logger = getLogger();

      const will = this.pendingWill;

      try {
        this.client = mqtt.connect({
          ...endpoint,
          clientId: options.clientId,
          clean: true,
          ...(options.credentials
            ? { username: options.credentials.username, password: options.credentials.password }
            : {}),
          keepalive: 60,
          reconnectPeriod: 5000,
          connectTimeout: this.operationTimeoutMs,
          will: will
            ? {
                topic: will.topic,
                payload: Buffer.from(will.payload),
                qos: will.qos,
                retain: will.retain,
              }
            : undefined,
        });
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        reject(ErrorCatalog.createError('MQTT_CONNECTION_FAILED', { brokerUrl: sanitizedUrl }, error));
        return;
      }

      const client = this.client;
      this.scope = Symbol();
      let settling = false;

      const onConnect = () => {
        if (settling) return;
        settling = true;
        cleanup();
        logger.info(`[MQTT] Connected to ${sanitizedUrl}`);
        resolve();
      };

      const onError = (err: Error) => {
        if (settling) return;
        settling = true;
        cleanup();
        if (this.client === client) this.client = null;

        const connectionError = ErrorCatalog.createError('MQTT_CONNECTION_FAILED', { brokerUrl: sanitizedUrl }, err);
        // mqtt.js keeps reconnecting after an initial error. Force-close the
        // failed client before exposing the failure to callers.
        const swallowCleanupError = () => {};
        client.on('error', swallowCleanupError);
        const rejectAfterCleanup = () => {
          client.removeListener('error', swallowCleanupError);
          reject(connectionError);
        };
        try {
          client.end(true, {}, rejectAfterCleanup);
        } catch {
          rejectAfterCleanup();
        }
      };

      // A broker can close before acknowledging a connection without emitting an error. Settle
      // the initial attempt so queued disconnects and broker changes can run.
      const onClose = () => onError(new Error('MQTT connection closed before the broker acknowledged it'));

      const cleanup = () => {
        this.cancelPending = null;
        client.removeListener('connect', onConnect);
        client.removeListener('error', onError);
        client.removeListener('close', onClose);
      };

      this.cancelPending = async () => {
        onError(new MqttConnectCancelled('Disconnected while connecting'));
        await attempt.catch(() => undefined);
      };
      client.on('connect', onConnect);
      client.on('error', onError);
      client.on('close', onClose);
    });
    await attempt;
  }

  async disconnect(force = false): Promise<void> {
    if (this.cancelPending) return this.cancelPending();
    const client = this.client;
    if (!client) return;
    this.client = null;
    // MQTT.js needs its own close and error listeners during shutdown.
    for (const dispose of this.disposers) dispose();
    await new Promise<void>((resolve, reject) => {
      // A graceful close waits indefinitely for outgoingEmpty after a lost acknowledgement.
      client.end(force || Object.keys(client.outgoing).length > 0, {}, (err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
    getLogger().info('[MQTT] Disconnected');
  }

  async publish(topic: string, payload: string, options?: MqttPublishOptions): Promise<void> {
    const client = this.requireClient();
    try {
      await this.withTimeout(
        client.publishAsync(topic, payload, {
          qos: options?.qos ?? 1,
          retain: options?.retain ?? false,
        }),
        'publish',
      );
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      throw ErrorCatalog.createError('MQTT_PUBLISH_FAILED', { topic }, error);
    }
  }

  async subscribe(topic: string, qos: 0 | 1 | 2 = 1): Promise<void> {
    const client = this.requireClient();
    try {
      await this.withTimeout(client.subscribeAsync(topic, { qos }), 'subscribe');
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      throw ErrorCatalog.createError('MQTT_SUBSCRIBE_FAILED', { topic }, error);
    }
  }

  async unsubscribe(topic: string): Promise<void> {
    await this.withTimeout(this.requireClient().unsubscribeAsync(topic), 'unsubscribe');
  }

  clearWill(): void {
    this.pendingWill = null;
  }

  setWill(topic: string, payload: string, qos: 0 | 1 | 2 = 1, retain: boolean = false): void {
    this.pendingWill = { topic, payload, qos, retain };
  }

  onMessage(handler: (topic: string, payload: Buffer) => void): () => void {
    const client = this.requireClient();
    client.on('message', handler);
    return this.track(() => client.removeListener('message', handler));
  }

  onConnect(handler: () => void): () => void {
    const client = this.requireClient();
    client.on('connect', handler);
    return this.track(() => client.removeListener('connect', handler));
  }

  onDisconnect(handler: () => void): () => void {
    const client = this.requireClient();
    client.on('close', handler);
    return this.track(() => client.removeListener('close', handler));
  }

  isConnected(): boolean {
    return this.client?.connected ?? false;
  }

  private requireClient(): mqtt.MqttClient {
    if (!this.client) throw ErrorCatalog.createError('MQTT_CLIENT_NOT_CONNECTED');
    return this.client;
  }

  private track(remove: () => void): () => void {
    const dispose = () => {
      if (this.disposers.delete(dispose)) remove();
    };
    this.disposers.add(dispose);
    return dispose;
  }

  private async withTimeout(operation: Promise<unknown>, name: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        operation,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`MQTT ${name} timed out after ${this.operationTimeoutMs}ms`)),
            this.operationTimeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
