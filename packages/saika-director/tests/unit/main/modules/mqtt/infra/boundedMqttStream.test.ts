// SPDX-License-Identifier: Apache-2.0
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { connectAsync, type MqttClient } from 'mqtt';
import { describe, expect, it } from 'vitest';

import { boundedMqttStream } from '@/main/modules/mqtt/infra/boundedMqttStream';
import { EmbeddedMqttBroker } from '@/main/modules/mqtt/infra/EmbeddedMqttBroker';

function header(type: number, length: number): Buffer {
  const bytes = [type << 4];
  do {
    const digit = length % 128;
    length = Math.floor(length / 128);
    bytes.push(length ? digit + 128 : digit);
  } while (length);
  return Buffer.from(bytes);
}

async function receive(...chunks: Buffer[]): Promise<Buffer> {
  const socket = new PassThrough();
  const result = buffer(boundedMqttStream(socket));
  for (const chunk of chunks) socket.write(chunk);
  socket.end();
  return result;
}

describe('bounded MQTT input', () => {
  it('preserves fragmented and coalesced packets, including empty control packets', async () => {
    const messages = Buffer.concat([
      header(12, 0),
      header(3, 128),
      Buffer.alloc(128, 0xff),
      header(3, 1),
      Buffer.from([0x80]),
      header(12, 0),
    ]);
    for (let split = 0; split <= messages.length; split++) {
      const result = await receive(messages.subarray(0, split), messages.subarray(split));
      expect(result.equals(messages)).toBe(true);
    }
  });

  it('passes through an incomplete payload without buffering the entire packet', async () => {
    const socket = new PassThrough();
    const stream = boundedMqttStream(socket);
    const first = once(stream, 'data');
    const prefix = Buffer.concat([header(3, 100), Buffer.from('a')]);
    socket.write(prefix);
    expect((await first)[0]).toEqual(prefix);
    const end = once(stream, 'end');
    socket.end(Buffer.alloc(99));
    await end;
  });

  it.each([
    [1, 65_536],
    [8, 65_536],
    [3, 4 * 1024 * 1024 + 65_539],
  ])('allows packet type %i at its exact limit and closes on the next byte', async (type, limit) => {
    const prefix = header(type, limit);
    const payload = Buffer.alloc(limit, 0xff);
    const result = await receive(...Array.from(prefix, (byte) => Buffer.from([byte])), payload, header(12, 0));
    expect(result.equals(Buffer.concat([prefix, payload, header(12, 0)]))).toBe(true);

    const socket = new PassThrough();
    const stream = boundedMqttStream(socket);
    const rejected = buffer(stream);
    socket.write(header(12, 0));
    for (const byte of header(type, limit + 1)) socket.write(Buffer.from([byte]));
    // Reject the declaration even if no payload ever follows it.
    await expect(rejected).rejects.toThrow(/length/);
    expect(stream.destroyed).toBe(true);
    expect(socket.destroyed).toBe(true);
  });

  it('rejects a length that would require a fifth byte', async () => {
    await expect(receive(Buffer.from([0x30, 0x80, 0x80, 0x80, 0x80]))).rejects.toThrow(/length/);
  });

  it('disconnects only the over-limit sender before acknowledging a non-retained publication', async () => {
    const broker = new EmbeddedMqttBroker({ port: 0 });
    const clients: MqttClient[] = [];
    try {
      await broker.start();
      const url = `mqtt://127.0.0.1:${broker.port}`;
      const sender = await connectAsync(url, { reconnectPeriod: 0 });
      clients.push(sender);
      const other = await connectAsync(url, { reconnectPeriod: 0 });
      clients.push(other);

      const result = new Promise<string>((resolve) => {
        sender.once('close', () => resolve('closed'));
        sender.publish('saika/test', Buffer.alloc(4 * 1024 * 1024 + 65_536), { qos: 1, retain: false }, (error) => {
          if (!error) resolve('acknowledged');
        });
      });
      await expect(result).resolves.toBe('closed');
      await other.publishAsync('saika/test', 'normal', { qos: 1 });
      expect(other.connected).toBe(true);
    } finally {
      await Promise.all(clients.map((client) => client.endAsync(true)));
      await broker.stop();
    }
  });
});
