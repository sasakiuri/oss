// SPDX-License-Identifier: Apache-2.0
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';

import type { IMqttClientService } from '../domain/IMqttClientService';

export type PublishRetained = (topic: string, payload: string) => Promise<void>;

/** A queued update or clear must use the client that requested it, including across asynchronous reads. */
export class RetainedPublicationQueue {
  private readonly queue = new SerialQueue();

  constructor(private readonly client: IMqttClientService) {}

  run<T>(operation: (publish: PublishRetained) => Promise<T>): Promise<T> {
    const scope = this.client.connectionScope;
    const assertCurrent = () => {
      if (this.client.connectionScope !== scope) throw new Error('MQTT connection changed during retained publication');
    };
    return this.queue.run(() =>
      operation(async (topic, payload) => {
        assertCurrent();
        await this.client.publish(topic, payload, { qos: 1, retain: true });
        assertCurrent();
      }),
    );
  }

  clear(topic: string): Promise<void> {
    return this.run((publish) => publish(topic, ''));
  }
}
