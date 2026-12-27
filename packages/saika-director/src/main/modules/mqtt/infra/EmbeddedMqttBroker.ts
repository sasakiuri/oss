import { Aedes } from 'aedes';
import { createServer, type Server, type Socket } from 'node:net';
import { Logger } from '@/shared/logging';
import type { Client } from 'aedes';
import {
  EMBEDDED_BROKER_LOOPBACK,
  EmbeddedMqttAccessPolicy,
  type EmbeddedMqttSecurityConfig,
  type MqttPrincipal,
} from '../domain/EmbeddedMqttAccessPolicy';

import { boundedMqttStream } from './boundedMqttStream';
import { RetainedMessageBudget } from './RetainedMessageBudget';
import type { MqttRetainedMessageStore } from './SqliteMqttRetainedMessageStore';

const logger = Logger.create('EmbeddedMqttBroker');

export interface BrokerConfig {
  port: number;
  maxConnections?: number;
  security?: EmbeddedMqttSecurityConfig;
}

export class EmbeddedMqttBroker {
  private aedes: Aedes | null = null;
  private server: Server | null = null;
  private _running = false;
  private config: BrokerConfig;
  private readonly principals = new WeakMap<Client, MqttPrincipal>();

  constructor(
    config: BrokerConfig,
    private readonly retainedMessageStore?: MqttRetainedMessageStore,
  ) {
    this.config = config;
  }

  get running(): boolean {
    return this._running;
  }

  get port(): number {
    const address = this.server?.address();
    if (address && typeof address === 'object') return address.port;
    return this.config.port;
  }

  async start(): Promise<void> {
    if (this._running) return;

    try {
      const access = new EmbeddedMqttAccessPolicy(this.config.security ?? { mode: 'DISABLED' });
      const budget = new RetainedMessageBudget();
      this.aedes = await Aedes.createBroker({
        ...(access.enabled
          ? {
              authenticate: (client, username, password, callback) => {
                const principal = access.authenticate(username, password);
                if (!principal || !access.canConnect(principal, client.id, client.clean)) {
                  callback(authenticationError(), false);
                  return;
                }
                this.principals.set(client, principal);
                callback(null, true);
              },
              authorizeSubscribe: (client, subscription, callback) => {
                const principal = this.principals.get(client);
                callback(
                  principal && access.canSubscribe(principal, client.id, subscription.topic)
                    ? null
                    : new Error('MQTT subscription is not authorized'),
                  principal && access.canSubscribe(principal, client.id, subscription.topic) ? subscription : null,
                );
              },
            }
          : {}),
        authorizePublish: (client, packet, callback) => {
          try {
            const principal = client ? this.principals.get(client) : undefined;
            if (access.enabled && (!principal || !access.canPublish(principal, client!.id, packet.topic))) {
              callback(new Error('MQTT publication is not authorized'));
              return;
            }
            if (packet.retain) {
              budget.apply(packet.topic, Buffer.byteLength(packet.payload), () => {
                this.retainedMessageStore?.apply({
                  topic: packet.topic,
                  payload: Buffer.from(packet.payload),
                  qos: packet.qos,
                  retain: true,
                });
              });
            }
            callback(null);
          } catch (error) {
            callback(error instanceof Error ? error : new Error(String(error)));
          }
        },
      });
      await this.restoreRetainedMessages(this.aedes, budget);

      const broker = this.aedes;
      const sockets = new Set<Socket>();
      // Aedes closes registered clients, but a TCP peer still waiting to send CONNECT
      // is absent from its client list and would hold server.close() open.
      broker.once('closed', () => {
        for (const socket of sockets) socket.destroy();
      });
      this.server = createServer((socket) => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
        broker.handle(boundedMqttStream(socket));
      });
      this.server.maxConnections = this.config.maxConnections ?? 100;

      await new Promise<void>((resolve, reject) => {
        const onStartupError = (err: Error): void => {
          reject(err);
        };

        this.server!.once('error', onStartupError);

        // The anonymous broker is for a Director and Lane on the same computer only.
        const host = access.enabled ? undefined : EMBEDDED_BROKER_LOOPBACK;
        this.server!.listen({ port: this.config.port, host }, () => {
          this.server!.removeListener('error', onStartupError);

          // Persistent error handler to prevent unhandled 'error' events
          // from crashing the process after successful startup
          this.server!.on('error', (err: Error) => {
            logger.logError('Embedded MQTT broker runtime error', err);
          });

          this._running = true;
          logger.info(`Embedded MQTT broker started on port ${this.port}`);
          resolve();
        });
      });
    } catch (error) {
      logger.logError(
        'Failed to start embedded MQTT broker',
        error instanceof Error ? error : new Error(String(error)),
      );
      await this.cleanup();
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (!this.server && !this.aedes) return;

    await this.cleanup();
    logger.info('Embedded MQTT broker stopped');
  }

  private async cleanup(): Promise<void> {
    const server = this.server;
    const aedes = this.aedes;
    this._running = false;
    this.server = null;
    this.aedes = null;

    await Promise.all([
      new Promise<void>((resolve) => {
        if (!server || !server.listening) return resolve();
        server.close((serverErr) => {
          if (serverErr) logger.logError('Error closing TCP server', serverErr);
          resolve();
        });
      }),
      new Promise<void>((resolve) => {
        if (!aedes) return resolve();
        aedes.close(resolve);
      }),
    ]);
  }

  private async restoreRetainedMessages(aedes: Aedes, budget: RetainedMessageBudget): Promise<void> {
    const retainedMessages = this.retainedMessageStore?.loadAll() ?? [];
    for (const message of retainedMessages) {
      budget.apply(message.topic, message.payload.length);
      await new Promise<void>((resolve, reject) => {
        aedes.publish(
          {
            cmd: 'publish',
            topic: message.topic,
            payload: message.payload,
            qos: message.qos,
            retain: true,
            dup: false,
          },
          (error) => (error ? reject(error) : resolve()),
        );
      });
    }
  }
}

function authenticationError(): Error & { returnCode: number } {
  return Object.assign(new Error('Bad MQTT username or password'), { returnCode: 4 });
}
