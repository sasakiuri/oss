// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DirectorMqttConnection } from '@/main/modules/mqtt/application/DirectorMqttConnection';

import { FakeMqttTransport } from '../../../../../helpers/FakeMqttTransport';

function setup() {
  const transport = new FakeMqttTransport();
  const callbacks = {
    onMessage: vi.fn(),
    onSessionReset: vi.fn(),
    onDisconnecting: vi.fn(),
    onReady: vi.fn(),
    onStateChanged: vi.fn(),
    onError: vi.fn(),
    onDebugLog: vi.fn(),
  };
  const connection = new DirectorMqttConnection(
    transport,
    { directorId: 'director', resubscribeRetryMs: 50 },
    callbacks,
  );
  return { transport, callbacks, connection };
}

describe('DirectorMqttConnection', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('becomes ready after all subscriptions, reuses the session, and sanitizes connection logs', async () => {
    const { transport, callbacks, connection } = setup();
    let release!: () => void;
    transport.subscribeBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const brokerUrl = 'mqtt://operator:password@localhost:1883';
    const connecting = connection.connect(brokerUrl);
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.isConnected()).toBe(false);
    expect(() => connection.assertConnected()).toThrow('MQTT client is not connected');
    release();
    await connecting;
    expect(transport.subscriptions).toEqual([
      'saika/lane/+/hardware/#',
      'saika/lane/+/safety/state',
      'saika/lane/+/range-officer/request',
      'saika/lane/+/qualification-malfunction/signal',
      'saika/lane/+/est-complaint/signal',
      'saika/lane/+/command/+/acknowledgement',
      'saika/competition/+/#',
    ]);
    expect(connection.isConnected()).toBe(true);
    expect(connection.brokerUrl).toBe(brokerUrl);
    expect(callbacks.onReady).toHaveBeenCalledOnce();
    expect(callbacks.onDebugLog).toHaveBeenCalledWith('Connected to mqtt://***@localhost:1883');
    await connection.connect(brokerUrl);
    expect(transport.connectCalls).toBe(1);
    await connection.disconnect();
  });

  it('rolls back a failed initial subscription and allows a fresh connection', async () => {
    const { transport, callbacks, connection } = setup();
    transport.subscribeError = new Error('subscription failed');
    await expect(connection.connect('mqtt://localhost')).rejects.toThrow('subscription failed');
    expect(connection.brokerUrl).toBeNull();
    expect(connection.isConnected()).toBe(false);
    expect(callbacks.onSessionReset).toHaveBeenCalledTimes(2);
    transport.emitMessage('topic', {});
    expect(callbacks.onMessage).not.toHaveBeenCalled();
    transport.subscribeError = null;
    await connection.connect('mqtt://localhost');
    expect(connection.isConnected()).toBe(true);
    await connection.disconnect();
  });

  it('does not become ready when the initial subscription finishes after a disconnect', async () => {
    const { transport, callbacks, connection } = setup();
    let release!: () => void;
    transport.subscribeBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const connecting = connection.connect('mqtt://localhost');
    await vi.advanceTimersByTimeAsync(0);
    transport.emitDisconnected();
    release();
    await expect(connecting).rejects.toThrow(/connection changed/i);
    expect(connection.ready).toBe(false);
    expect(callbacks.onReady).not.toHaveBeenCalled();
    expect(transport.subscriptions).toHaveLength(1);
    transport.emitConnected();
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.isConnected()).toBe(true);
    expect(callbacks.onReady).toHaveBeenCalledOnce();
    await connection.disconnect();
  });

  it('does not tear down the replacement session on a late initial subscription error', async () => {
    const { transport, callbacks, connection } = setup();
    let fail!: (error: Error) => void;
    transport.subscribeBarrier = new Promise<void>((_resolve, reject) => {
      fail = reject;
    });
    const connecting = connection.connect('mqtt://first');
    await vi.advanceTimersByTimeAsync(0);
    await connection.disconnect();
    transport.subscribeBarrier = null;
    await connection.connect('mqtt://second');
    fail(new Error('First broker refused'));
    await expect(connecting).rejects.toThrow('First broker refused');
    expect(connection.isConnected()).toBe(true);
    expect(connection.brokerUrl).toBe('mqtt://second');
    transport.emitMessage('topic', {});
    expect(callbacks.onMessage).toHaveBeenCalledOnce();
    expect(transport.disconnectCalls).toBe(1);
    await connection.disconnect();
  });

  it('abandons a superseded broker switch while the first transport closes', async () => {
    const { transport, callbacks, connection } = setup();
    await connection.connect('mqtt://first');
    const disconnect = transport.disconnect.bind(transport);
    let release!: () => void;
    const closing = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(transport, 'disconnect').mockImplementationOnce(async () => {
      await disconnect();
      await closing;
    });
    const switching = connection.connect('mqtt://superseded');
    expect(connection.ready).toBe(false);
    await connection.connect('mqtt://replacement');
    release();
    await expect(switching).rejects.toThrow(/connection changed/i);
    expect(connection.brokerUrl).toBe('mqtt://replacement');
    expect(transport.connectCalls).toBe(2);
    expect(callbacks.onReady).toHaveBeenCalledTimes(2);
    await connection.disconnect();
  });

  it('retries failed reconnect subscriptions without repeatedly reporting the same outage', async () => {
    const { transport, callbacks, connection } = setup();
    await connection.connect('mqtt://localhost');
    transport.emitDisconnected();
    transport.subscribeError = new Error('subscription failed');
    transport.emitConnected();
    await vi.advanceTimersByTimeAsync(100);
    expect(connection.isConnected()).toBe(false);
    expect(callbacks.onError).toHaveBeenCalledOnce();
    transport.subscribeError = null;
    await vi.advanceTimersByTimeAsync(50);
    expect(connection.isConnected()).toBe(true);
    expect(callbacks.onReady).toHaveBeenCalledTimes(2);
    await connection.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores completion of an obsolete reconnect after disconnecting', async () => {
    const { transport, callbacks, connection } = setup();
    await connection.connect('mqtt://localhost');
    let release!: () => void;
    transport.subscribeBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    transport.emitDisconnected();
    transport.emitConnected();
    await connection.disconnect();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.isConnected()).toBe(false);
    expect(callbacks.onReady).toHaveBeenCalledOnce();
    expect(callbacks.onDisconnecting).toHaveBeenCalledOnce();
    // The pending subscription may complete, but the other filters belong to the obsolete session.
    expect(transport.subscriptions).toHaveLength(8);
    transport.emitMessage('topic', {});
    expect(callbacks.onMessage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('invalidates readiness and removes listeners even when graceful disconnect fails', async () => {
    const { transport, callbacks, connection } = setup();
    await connection.connect('mqtt://localhost');
    transport.disconnectError = new Error('close failed');
    await expect(connection.disconnect()).rejects.toThrow('close failed');
    transport.emitConnected();
    transport.emitMessage('topic', {});
    expect(connection.isConnected()).toBe(false);
    expect(callbacks.onMessage).not.toHaveBeenCalled();
    transport.disconnectError = null;
    await connection.connect('mqtt://localhost');
    expect(transport.connectCalls).toBe(2);
    transport.emitMessage('topic', { message: 'once' });
    expect(callbacks.onMessage).toHaveBeenCalledOnce();
    await connection.disconnect();
  });
});
