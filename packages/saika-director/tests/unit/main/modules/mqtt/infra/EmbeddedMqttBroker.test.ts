// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';
import { connectAsync, type MqttClient } from 'mqtt';
import { once } from 'node:events';
import { createConnection, Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EmbeddedMqttBroker } from '@/main/modules/mqtt/infra/EmbeddedMqttBroker';
import { SqliteMqttRetainedMessageStore } from '@/main/modules/mqtt/infra/SqliteMqttRetainedMessageStore';

import { migratedDatabase } from '../../../../../helpers/database';

describe('EmbeddedMqttBroker', () => {
  let broker: EmbeddedMqttBroker | null = null;
  let secondBroker: EmbeddedMqttBroker | null = null;
  let socket: Socket | null = null;
  let database: Database.Database | null = null;
  const mqttClients: MqttClient[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    socket?.destroy();
    await Promise.all(mqttClients.splice(0).map((client) => client.endAsync().catch(() => undefined)));
    if (secondBroker) await secondBroker.stop();
    if (broker) await broker.stop();
    database?.close();
    database = null;
  });

  it.each([undefined, { mode: 'DISABLED' } as const])(
    'binds an anonymous broker only to loopback (%o)',
    async (security) => {
      const listen = vi.spyOn(Server.prototype, 'listen');
      broker = new EmbeddedMqttBroker({ port: 0, security });
      await broker.start();

      expect((listen.mock.contexts[0] as Server).address()).toMatchObject({ address: '127.0.0.1', port: broker.port });
    },
  );

  it('accepts MQTT clients after asynchronous Aedes initialization', async () => {
    broker = new EmbeddedMqttBroker({ port: 0 });

    await broker.start();
    const connack = await new Promise<Buffer>((resolve, reject) => {
      socket = createConnection({ host: '127.0.0.1', port: broker!.port });
      socket.once('error', reject);
      socket.once('data', resolve);
      socket.once('connect', () => {
        // MQTT 3.1.1 CONNECT, clean session, client id "test".
        socket!.write(
          Buffer.from([
            0x10, 0x10, 0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c, 0x00, 0x04, 0x74, 0x65, 0x73, 0x74,
          ]),
        );
      });
    });

    expect(broker.running).toBe(true);
    expect([...connack.subarray(0, 4)]).toEqual([0x20, 0x02, 0x00, 0x00]);

    socket?.destroy();
    socket = null;
    await broker.stop();
    broker = null;
  });

  it('releases connections still waiting for MQTT CONNECT when the broker stops', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen');
    broker = new EmbeddedMqttBroker({ port: 0 });
    await broker.start();
    const accepted = once(listen.mock.contexts[0] as Server, 'connection');
    socket = createConnection({ host: '127.0.0.1', port: broker.port });
    const closed = once(socket, 'close');
    await accepted;

    await broker.stop();
    await closed;
    expect(socket.destroyed).toBe(true);

    await broker.start();
    expect(broker.running).toBe(true);
  });

  it('enforces configured credentials at the broker connection boundary', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen');
    broker = new EmbeddedMqttBroker({
      port: 0,
      security: {
        mode: 'REQUIRED',
        accounts: [
          { username: 'director', password: 'director-secret', role: 'DIRECTOR' },
          { username: 'lane', password: 'lane-secret', role: 'LANE' },
        ],
      },
    });
    await broker.start();
    expect((listen.mock.contexts[0] as Server).address()).toMatchObject({
      address: expect.stringMatching(/^(::|0\.0\.0\.0)$/),
    });
    const brokerUrl = `mqtt://127.0.0.1:${broker.port}`;

    await expect(
      connectAsync(brokerUrl, {
        clientId: 'saika-director-rejected',
        username: 'director',
        password: 'incorrect',
        reconnectPeriod: 0,
      }),
    ).rejects.toThrow();

    const director = await connectAsync(brokerUrl, {
      clientId: 'saika-director-authorized',
      username: 'director',
      password: 'director-secret',
      reconnectPeriod: 0,
    });
    mqttClients.push(director);
    expect(director.connected).toBe(true);

    const laneId = 'saika-lane-11111111-1111-4111-8111-111111111111';
    const lane = { username: 'lane', password: 'lane-secret', reconnectPeriod: 0 };
    const operator = { username: 'director', password: 'director-secret', reconnectPeriod: 0 };
    await expect(connectAsync(brokerUrl, { ...lane, clientId: 'not-a-lane' })).rejects.toThrow();
    await expect(connectAsync(brokerUrl, { ...operator, clientId: laneId })).rejects.toThrow();
    await expect(connectAsync(brokerUrl, { ...lane, clientId: laneId, clean: false })).rejects.toThrow();
    await expect(connectAsync(brokerUrl, { ...operator, clientId: 'operator', clean: false })).rejects.toThrow();
    const connected = await connectAsync(brokerUrl, { ...lane, clientId: laneId, clean: true });
    mqttClients.push(connected);
    expect(connected.connected).toBe(true);
    expect(director.connected).toBe(true);
  });

  it('cleans up a failed startup and can be started again', async () => {
    broker = new EmbeddedMqttBroker({ port: 0 });
    await broker.start();
    const occupiedPort = broker.port;

    secondBroker = new EmbeddedMqttBroker({ port: occupiedPort });
    await expect(secondBroker.start()).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(secondBroker.running).toBe(false);
    await expect(secondBroker.stop()).resolves.toBeUndefined();

    await broker.stop();
    broker = null;
    await secondBroker.start();
    expect(secondBroker.running).toBe(true);
  });

  it('refuses an oversized retained cache before listening and can recover after maintenance', async () => {
    database = migratedDatabase();
    database.exec(`
      WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 65537)
      INSERT INTO mqtt_retained_messages(topic, payload, qos)
      SELECT 'saika/test/' || n, zeroblob(1), 1 FROM seq
    `);
    const store = new SqliteMqttRetainedMessageStore(database);
    broker = new EmbeddedMqttBroker({ port: 0 }, store);
    const listen = vi.spyOn(Server.prototype, 'listen');
    await expect(broker.start()).rejects.toThrow(/cache is full/);
    expect(listen).not.toHaveBeenCalled();
    expect(broker.running).toBe(false);
    expect(database.prepare('SELECT count(*) AS records FROM mqtt_retained_messages').get()).toEqual({
      records: 65_537,
    });
    database.exec("DELETE FROM mqtt_retained_messages WHERE topic <> 'saika/test/1'");
    await broker.start();
    expect(broker.running).toBe(true);
  });

  it('restores retained messages from SQLite after the embedded broker restarts', async () => {
    database = migratedDatabase();
    const store = new SqliteMqttRetainedMessageStore(database);
    const security = {
      mode: 'REQUIRED',
      accounts: [
        { username: 'director', password: 'director-secret', role: 'DIRECTOR' },
        { username: 'lane', password: 'lane-secret', role: 'LANE' },
      ],
    } as const;
    broker = new EmbeddedMqttBroker({ port: 0, security }, store);
    await broker.start();

    const topic = 'saika/competition/11111111-1111-4111-8111-111111111111/state';
    const payload = Buffer.from('{"phase":"MATCH"}');
    const publisher = await connectAsync(`mqtt://127.0.0.1:${broker.port}`, {
      clientId: 'retained-publisher',
      username: 'director',
      password: 'director-secret',
      reconnectPeriod: 0,
    });
    mqttClients.push(publisher);
    await publisher.publishAsync(topic, payload, { qos: 1, retain: true });

    expect(database.prepare('SELECT payload, qos FROM mqtt_retained_messages WHERE topic = ?').get(topic)).toEqual({
      payload,
      qos: 1,
    });

    publisher.end(true);
    mqttClients.splice(mqttClients.indexOf(publisher), 1);
    await broker.stop();

    secondBroker = new EmbeddedMqttBroker({ port: 0, security }, store);
    await secondBroker.start();
    const subscriber = await connectAsync(`mqtt://127.0.0.1:${secondBroker.port}`, {
      clientId: 'retained-subscriber',
      username: 'director',
      password: 'director-secret',
      reconnectPeriod: 0,
    });
    mqttClients.push(subscriber);
    const restoredMessage = new Promise<{ payload: Buffer; retain: boolean }>((resolve) => {
      subscriber.once('message', (_receivedTopic, receivedPayload, packet) => {
        resolve({ payload: receivedPayload, retain: packet.retain });
      });
    });

    await subscriber.subscribeAsync(topic, { qos: 1 });

    await expect(restoredMessage).resolves.toEqual({ payload, retain: true });
  });
});
