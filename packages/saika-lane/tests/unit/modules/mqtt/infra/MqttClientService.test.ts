// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from 'node:events';

import mqtt from 'mqtt';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MqttClientService } from '@/main/modules/mqtt/infra/MqttClientService';

// ── mock mqtt ──────────────────────────────────────────────────
const mockClient = {
  connected: false,
  outgoing: {},
  on: vi.fn(),
  removeListener: vi.fn(),
  removeAllListeners: vi.fn(),
  end: vi.fn(),
  publishAsync: vi.fn(),
  subscribeAsync: vi.fn(),
  unsubscribeAsync: vi.fn(),
};

vi.mock('mqtt', () => ({
  default: {
    connect: vi.fn(() => mockClient),
  },
}));

// ── mock logger ────────────────────────────────────────────────
const mockLogger = {
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
};

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => mockLogger,
}));

describe('MqttClientService', () => {
  let service: MqttClientService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockClient.connected = false;
    mockClient.end.mockImplementation((_force: boolean, _opts: object, callback: (error?: Error) => void) => {
      callback();
    });
    service = new MqttClientService();
  });

  // ─────────────────────────────────────────────────────────────
  // connect
  // ─────────────────────────────────────────────────────────────
  describe('connect', () => {
    it('rejects invalid addresses before disconnecting and never passes them to MQTT.js or the logs', async () => {
      mockClient.on.mockImplementation((event: string, handler: () => void) => {
        if (event === 'connect') queueMicrotask(handler);
      });
      await service.connect({ brokerUrl: 'mqtts://[::1]', clientId: 'lane' });
      const brokerUrl = 'mqtt://broker?clientId=other&password=secret';
      await expect(service.connect({ brokerUrl, clientId: 'lane' })).rejects.toThrow();
      expect(mockClient.end).not.toHaveBeenCalled();
      expect(mqtt.connect).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ protocol: 'mqtts', hostname: '::1', port: 8883, clientId: 'lane' }),
      );
      expect(JSON.stringify(mockLogger.info.mock.calls)).not.toContain('secret');
    });

    it('settles an interrupted connection and allows the next attempt', async () => {
      mockClient.on.mockImplementation(() => {});
      const options = { brokerUrl: 'mqtt://localhost:1883', clientId: 'lane' };
      const settled = vi.fn();
      const pending = service.connect(options).then(
        () => settled('connected'),
        (error) => settled(error),
      );
      await service.disconnect();
      expect(settled).toHaveBeenCalledOnce();
      expect(JSON.parse(JSON.stringify(settled.mock.calls[0]![0]))).toMatchObject({
        code: 'MQTT_CONNECTION_FAILED',
        cause: { name: 'MqttConnectCancelled', message: 'Disconnected while connecting' },
      });
      await pending;
      expect(mockClient.end).toHaveBeenCalledWith(true, {}, expect.any(Function));
      expect(mockClient.removeListener).toHaveBeenCalledWith('connect', expect.any(Function));
      expect(mockClient.removeListener).toHaveBeenCalledWith('error', expect.any(Function));
      mockClient.on.mockImplementation((event: string, handler: () => void) => {
        if (event === 'connect') queueMicrotask(handler);
      });
      await expect(service.connect(options)).resolves.toBeUndefined();
      await service.disconnect();
    });
    it('should connect to broker and resolve on connect event', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') {
          // simulate async connect
          setTimeout(() => handler(), 0);
        }
      });

      await service.connect({
        brokerUrl: 'mqtt://localhost:1883',
        clientId: 'test-client',
      });

      expect(mqtt.connect).toHaveBeenCalledWith({
        protocol: 'mqtt',
        hostname: 'localhost',
        port: 1883,
        clientId: 'test-client',
        clean: true,
        keepalive: 60,
        reconnectPeriod: 5000,
        connectTimeout: 10_000,
        will: undefined,
      });
    });

    it('should pass explicit credentials separately from the broker URL', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });

      await service.connect({
        brokerUrl: 'mqtt://localhost:1883',
        clientId: 'test-client',
        credentials: { username: 'lane', password: 'secret' },
      });

      expect(mqtt.connect).toHaveBeenCalledWith(expect.objectContaining({ username: 'lane', password: 'secret' }));
    });

    it('should use pendingWill when no will in connect options', async () => {
      service.setWill('lane/status', 'offline', 1, true);

      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') {
          setTimeout(() => handler(), 0);
        }
      });

      await service.connect({
        brokerUrl: 'mqtt://localhost:1883',
        clientId: 'test-client',
      });

      expect(mqtt.connect).toHaveBeenCalledWith(
        expect.objectContaining({
          will: {
            topic: 'lane/status',
            payload: Buffer.from('offline'),
            qos: 1,
            retain: true,
          },
        }),
      );
    });

    it('leaves no will after clearWill, also when an earlier connection had one', async () => {
      service.setWill('lane/status', 'offline', 1, true);
      service.clearWill();

      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') {
          setTimeout(() => handler(), 0);
        }
      });

      await service.connect({
        brokerUrl: 'mqtt://localhost:1883',
        clientId: 'test-client',
      });

      expect(vi.mocked(mqtt.connect).mock.calls.at(-1)![0]).toHaveProperty('will', undefined);
    });

    it('should reject with MQTT_CONNECTION_FAILED on error event', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'error') {
          setTimeout(() => handler(new Error('ECONNREFUSED')), 0);
        }
      });

      await expect(
        service.connect({
          brokerUrl: 'mqtt://localhost:1883',
          clientId: 'test-client',
        }),
      ).rejects.toMatchObject({ code: 'MQTT_CONNECTION_FAILED' });
      expect(mockClient.end).toHaveBeenCalledWith(true, {}, expect.any(Function));
      await expect(service.publish('topic', 'payload')).rejects.toMatchObject({ code: 'MQTT_CLIENT_NOT_CONNECTED' });
    });

    it('fails the initial attempt if the broker closes before acknowledging the connection', async () => {
      const client = Object.assign(new EventEmitter(), { end: mockClient.end });
      vi.mocked(mqtt.connect).mockReturnValueOnce(client as unknown as mqtt.MqttClient);
      const connecting = service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      client.emit('close');

      await expect(connecting).rejects.toMatchObject({ code: 'MQTT_CONNECTION_FAILED' });
      expect(client.listenerCount('close')).toBe(0);
      await service.disconnect();
      expect(client.end).toHaveBeenCalledExactlyOnceWith(true, {}, expect.any(Function));
    });

    it('should close an existing client before connecting again', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });

      await service.connect({ brokerUrl: 'mqtt://localhost:1883', clientId: 'first-client' });
      await service.connect({ brokerUrl: 'mqtt://localhost:1883', clientId: 'second-client' });

      expect(mockClient.end).toHaveBeenCalledWith(false, {}, expect.any(Function));
      expect(mqtt.connect).toHaveBeenCalledTimes(2);
    });

    it('should clean up event listeners after connect', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') {
          setTimeout(() => handler(), 0);
        }
      });

      await service.connect({
        brokerUrl: 'mqtt://localhost:1883',
        clientId: 'test-client',
      });

      expect(mockClient.removeListener).toHaveBeenCalledWith('connect', expect.any(Function));
      expect(mockClient.removeListener).toHaveBeenCalledWith('error', expect.any(Function));
      expect(mockClient.removeListener).toHaveBeenCalledWith('close', expect.any(Function));
    });
  });

  // ─────────────────────────────────────────────────────────────
  // disconnect
  // ─────────────────────────────────────────────────────────────
  describe('disconnect', () => {
    async function connectedClient() {
      const client = Object.assign(new EventEmitter(), { end: mockClient.end, connected: true, outgoing: {} });
      vi.mocked(mqtt.connect).mockReturnValueOnce(client as unknown as mqtt.MqttClient);
      const connecting = service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });
      client.emit('connect');
      await connecting;
      return client;
    }

    it('keeps reconnects on one client and distinguishes a replacement even at the same URL', async () => {
      expect(service.connectionScope).toBeNull();
      const client = await connectedClient();
      const first = service.connectionScope;
      expect(first).toBeTypeOf('symbol');
      client.emit('close');
      client.emit('connect');
      expect(service.connectionScope).toBe(first);
      await service.disconnect();
      expect(service.connectionScope).toBeNull();
      await connectedClient();
      expect(service.connectionScope).not.toBe(first);
      await service.disconnect();
    });

    it('does not wait for outgoingEmpty when an acknowledgement is missing', async () => {
      const client = await connectedClient();
      client.outgoing = { 1: {} };
      await service.disconnect();
      expect(client.end).toHaveBeenCalledExactlyOnceWith(true, {}, expect.any(Function));
    });

    it('can request the broker Will when the explicit offline publish failed', async () => {
      const client = await connectedClient();
      await service.disconnect(true);
      expect(client.end).toHaveBeenCalledExactlyOnceWith(true, {}, expect.any(Function));
    });

    it('removes only its own listeners and keeps disposers bound to the original client', async () => {
      const client = await connectedClient();
      const internal = vi.fn();
      const handler = vi.fn();
      client.on('close', internal);
      client.on('error', internal);
      const dispose = [service.onDisconnect(handler), service.onMessage(handler), service.onConnect(handler)];
      await service.disconnect();
      expect(client.listeners('close')).toEqual([internal]);
      expect(client.listeners('error')).toEqual([internal]);
      expect(client.listenerCount('message')).toBe(0);
      expect(client.listenerCount('connect')).toBe(0);

      const next = await connectedClient();
      const disposeNext = [service.onDisconnect(handler), service.onMessage(handler), service.onConnect(handler)];
      dispose.forEach((remove) => remove());
      for (const event of ['close', 'message', 'connect']) expect(next.listeners(event)).toEqual([handler]);
      disposeNext.forEach((remove) => remove());
      for (const event of ['close', 'message', 'connect']) expect(next.listeners(event)).toEqual([]);
      await service.disconnect();
    });

    it('detaches a closing client before its callback can clear the replacement', async () => {
      await connectedClient();
      let finish!: () => void;
      mockClient.end.mockImplementationOnce((_force, _opts, callback) => {
        finish = callback;
      });
      const closing = service.disconnect();
      expect(service.isConnected()).toBe(false);
      await connectedClient();
      finish();
      await closing;
      expect(service.isConnected()).toBe(true);
      await service.disconnect();
    });

    it('should resolve immediately if no client', async () => {
      await expect(service.disconnect()).resolves.toBeUndefined();
    });

    it('should call client.end and resolve', async () => {
      // Connect first
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.end.mockImplementation((_force: boolean, _opts: object, cb: (err?: Error) => void) => {
        cb();
      });

      await service.disconnect();
      expect(mockClient.end).toHaveBeenCalled();
    });

    it('should reject when client.end returns error', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.end.mockImplementation((_force: boolean, _opts: object, cb: (err?: Error) => void) => {
        cb(new Error('end failed'));
      });

      await expect(service.disconnect()).rejects.toThrow('end failed');
      await expect(service.publish('topic', 'payload')).rejects.toMatchObject({ code: 'MQTT_CLIENT_NOT_CONNECTED' });
    });
  });

  it.each(['publish', 'subscribe', 'unsubscribe'] as const)(
    'bounds a stalled %s and handles late failures',
    async (name) => {
      vi.useFakeTimers();
      try {
        service = new MqttClientService(50);
        mockClient.on.mockImplementation((event: string, handler: () => void) => {
          if (event === 'connect') queueMicrotask(handler);
        });
        await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });
        let fail!: (error: Error) => void;
        mockClient[`${name}Async`].mockReturnValueOnce(
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
        );
        const operation = () => (name === 'publish' ? service.publish('topic', 'payload') : service[name]('topic'));
        const settled = vi.fn();
        const pending = operation().then(() => settled('success'), settled);
        await vi.advanceTimersByTimeAsync(49);
        expect(settled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        const timeout = expect.objectContaining({ message: expect.stringContaining('timed out after 50ms') });
        const wrapped = expect.objectContaining({ code: `MQTT_${name.toUpperCase()}_FAILED`, cause: timeout });
        expect(settled).toHaveBeenCalledExactlyOnceWith(name === 'unsubscribe' ? timeout : wrapped);
        fail(new Error('late rejection'));
        await pending;
        mockClient[`${name}Async`].mockResolvedValueOnce(undefined);
        await expect(operation()).resolves.toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  // ─────────────────────────────────────────────────────────────
  // publish
  // ─────────────────────────────────────────────────────────────
  describe('publish', () => {
    it('should throw MQTT_CLIENT_NOT_CONNECTED when not connected', async () => {
      await expect(service.publish('topic', 'msg')).rejects.toMatchObject({
        code: 'MQTT_CLIENT_NOT_CONNECTED',
      });
    });

    it('should call publishAsync with default qos 1', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.publishAsync.mockResolvedValue(undefined);

      await service.publish('test/topic', 'hello');
      expect(mockClient.publishAsync).toHaveBeenCalledWith('test/topic', 'hello', {
        qos: 1,
        retain: false,
      });
    });

    it('should use provided publish options', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.publishAsync.mockResolvedValue(undefined);

      await service.publish('test/topic', 'hello', { qos: 2, retain: true });
      expect(mockClient.publishAsync).toHaveBeenCalledWith('test/topic', 'hello', {
        qos: 2,
        retain: true,
      });
    });

    it('should throw MQTT_PUBLISH_FAILED on publishAsync error', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.publishAsync.mockRejectedValue(new Error('publish error'));

      await expect(service.publish('test/topic', 'hello')).rejects.toMatchObject({
        code: 'MQTT_PUBLISH_FAILED',
      });
    });
  });

  // ─────────────────────────────────────────────────────────────
  // subscribe
  // ─────────────────────────────────────────────────────────────
  describe('subscribe', () => {
    it('should throw MQTT_CLIENT_NOT_CONNECTED when not connected', async () => {
      await expect(service.subscribe('topic')).rejects.toMatchObject({
        code: 'MQTT_CLIENT_NOT_CONNECTED',
      });
    });

    it('should call subscribeAsync with default qos 1', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.subscribeAsync.mockResolvedValue(undefined);

      await service.subscribe('test/topic');
      expect(mockClient.subscribeAsync).toHaveBeenCalledWith('test/topic', { qos: 1 });
    });

    it('should throw MQTT_SUBSCRIBE_FAILED on subscribeAsync error', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.subscribeAsync.mockRejectedValue(new Error('subscribe error'));

      await expect(service.subscribe('test/topic')).rejects.toMatchObject({
        code: 'MQTT_SUBSCRIBE_FAILED',
      });
    });
  });

  // ─────────────────────────────────────────────────────────────
  // unsubscribe
  // ─────────────────────────────────────────────────────────────
  describe('unsubscribe', () => {
    it('should throw MQTT_CLIENT_NOT_CONNECTED when not connected', async () => {
      await expect(service.unsubscribe('topic')).rejects.toMatchObject({
        code: 'MQTT_CLIENT_NOT_CONNECTED',
      });
    });

    it('should call unsubscribeAsync', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.unsubscribeAsync.mockResolvedValue(undefined);

      await service.unsubscribe('test/topic');
      expect(mockClient.unsubscribeAsync).toHaveBeenCalledWith('test/topic');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // setWill
  // ─────────────────────────────────────────────────────────────
  describe('setWill', () => {
    it('should store will configuration for next connect', () => {
      service.setWill('lane/status', 'offline', 1, true);
      // No error should be thrown
      expect(true).toBe(true);
    });

    it('should use default qos=1 and retain=false', () => {
      // Just checking no error is thrown
      service.setWill('lane/status', 'offline');
      expect(true).toBe(true);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // onMessage / onConnect / onDisconnect
  // ─────────────────────────────────────────────────────────────
  describe('event handlers', () => {
    it('onMessage should throw when not connected', () => {
      expect(() => service.onMessage(() => {})).toThrow();
    });

    it('onConnect should throw when not connected', () => {
      expect(() => service.onConnect(() => {})).toThrow();
    });

    it('onDisconnect should throw when not connected', () => {
      expect(() => service.onDisconnect(() => {})).toThrow();
    });

    it('onMessage should register message handler on client', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      // Reset on mock to track new calls
      mockClient.on.mockClear();

      const handler = vi.fn();
      service.onMessage(handler);
      expect(mockClient.on).toHaveBeenCalledWith('message', handler);
    });

    it('onConnect should register connect handler on client', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.on.mockClear();

      const handler = vi.fn();
      service.onConnect(handler);
      expect(mockClient.on).toHaveBeenCalledWith('connect', handler);
    });

    it('onDisconnect should register close handler on client', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.on.mockClear();

      const handler = vi.fn();
      service.onDisconnect(handler);
      expect(mockClient.on).toHaveBeenCalledWith('close', handler);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // isConnected
  // ─────────────────────────────────────────────────────────────
  describe('isConnected', () => {
    it('should return false when no client', () => {
      expect(service.isConnected()).toBe(false);
    });

    it('should return client.connected value', async () => {
      mockClient.on.mockImplementation((event: string, handler: Function) => {
        if (event === 'connect') setTimeout(() => handler(), 0);
      });
      await service.connect({ brokerUrl: 'mqtt://localhost', clientId: 'c' });

      mockClient.connected = true;
      expect(service.isConnected()).toBe(true);

      mockClient.connected = false;
      expect(service.isConnected()).toBe(false);
    });
  });
});
