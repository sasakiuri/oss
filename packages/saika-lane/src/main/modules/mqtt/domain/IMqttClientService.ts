// SPDX-License-Identifier: Apache-2.0
/** Cancellation retains the normal failure code but disconnect owns its cleanup and notification. */
export class MqttConnectCancelled extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MqttConnectCancelled';
  }
}

export interface MqttConnectOptions {
  brokerUrl: string;
  clientId: string;
  credentials?: {
    username: string;
    password: string;
  };
}

export interface MqttPublishOptions {
  qos?: 0 | 1 | 2;
  retain?: boolean;
}

export interface IMqttClientService {
  /** Stable across automatic reconnects, replaced when a new MQTT client takes over. */
  readonly connectionScope: symbol | null;
  connect(options: MqttConnectOptions): Promise<void>;
  /** Force a socket close to trigger the broker Will if publishing the offline state failed. */
  disconnect(force?: boolean): Promise<void>;
  publish(topic: string, payload: string, options?: MqttPublishOptions): Promise<void>;
  subscribe(topic: string, qos?: 0 | 1 | 2): Promise<void>;
  unsubscribe(topic: string): Promise<void>;
  setWill(topic: string, payload: string, qos?: 0 | 1 | 2, retain?: boolean): void;
  /** Forgets the will set for earlier connections, so the next connection leaves none. */
  clearWill(): void;
  onMessage(handler: (topic: string, payload: Buffer) => void): () => void;
  onConnect(handler: () => void): () => void;
  onDisconnect(handler: () => void): () => void;
  isConnected(): boolean;
}
