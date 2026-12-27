// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import {
  MqttConnectionController,
  type MqttConnectionControllerDeps,
} from '@/main/modules/mqtt/application/MqttConnectionController';
import { MqttConnectCancelled } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { createMockMqttClient } from '../../../../helpers/mockDependencies';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const LANE_ID = '550e8400-e29b-41d4-a716-446655440000';

function setup(ready = true) {
  const calls: string[] = [];
  let connected = false;
  const record =
    (name: string, result?: unknown) =>
    (...args: unknown[]) => {
      calls.push(args.length > 0 ? `${name} ${JSON.stringify(args)}` : name);
      return result;
    };
  const recordAsync = (name: string) => vi.fn(async () => void calls.push(name));
  const mqttClient = {
    ...createMockMqttClient(),
    isConnected: () => connected,
    setWill: vi.fn(record('setWill')),
    clearWill: vi.fn(record('clearWill')),
    connect: vi.fn(async () => {
      calls.push('connect');
      connected = true;
    }),
    disconnect: vi.fn(async () => {
      calls.push('disconnect');
      connected = false;
    }),
  } satisfies MqttConnectionControllerDeps['mqttClient'];
  const eventBus = { emit: vi.fn((event: { type: string }) => calls.push(`event ${event.type}`)) };
  const settings = {
    enabled: true,
    brokerUrl: 'mqtt://user:secret@broker:1883',
    laneAlias: 'Lane 4',
    autoConnect: false,
  };
  const deps: MqttConnectionControllerDeps = {
    mqttClient,
    settingsStore: {
      getMqttSettings: () => ({ ...settings, laneId: LANE_ID }),
      saveMqttSettings: vi.fn(
        record('saveMqttSettings'),
      ) as unknown as MqttConnectionControllerDeps['settingsStore']['saveMqttSettings'],
    },
    laneIdentity: { laneId: () => LANE_ID },
    eventBus: eventBus as unknown as IEventBus,
    isReady: () => ready,
    credentials: undefined,
    hardwarePublisher: {
      getWillTopic: () => 'will',
      getWillPayload: () => 'offline',
      publishOfflineState: recordAsync('hardware offline'),
      publishState: vi.fn(record('hardware state')),
      resumePublishing: vi.fn(record('resume hardware')),
      setRuntimeLaneAlias: vi.fn(record('alias')),
      startHeartbeat: vi.fn(record('start heartbeat')),
      stopHeartbeat: vi.fn(record('stop heartbeat')),
    },
    retainedTopics: [
      { scope: 'lane', publish: recordAsync('safety') },
      { scope: 'ready', publish: recordAsync('ready 1') },
      { scope: 'ready', publish: recordAsync('ready 2') },
    ],
    tier1Handler: { subscribe: recordAsync('subscribe'), unsubscribe: recordAsync('unsubscribe') },
    retainPublisher: {
      registerCallbacks: vi.fn(record('callbacks')),
      recordManualDisconnect: recordAsync('manual disconnect'),
      republish: recordAsync('republish'),
    },
  };
  return { controller: new MqttConnectionController(deps), deps, calls, eventBus, recordAsync };
}

describe('MqttConnectionController', () => {
  it('refuses invalid destinations before stopping a working connection or saving the address', async () => {
    const { controller, deps, calls } = setup();
    await controller.connect({ brokerUrl: 'mqtt://broker:1883' });
    calls.length = 0;
    await expect(controller.connect({ brokerUrl: 'mqtt://broker?clientId=other', autoConnect: true })).rejects.toThrow(
      'Invalid MQTT broker URL',
    );
    expect(calls).toEqual([]);
    expect(deps.mqttClient.isConnected()).toBe(true);
    expect(deps.settingsStore.saveMqttSettings).not.toHaveBeenCalled();
  });

  it('withholds unvalidated saved credentials from status and events', async () => {
    const { controller, eventBus } = setup();
    expect(controller.status().brokerUrl).toBe('');
    await controller.connect({ brokerUrl: 'mqtt://broker' });
    await controller.afterReady();
    expect(controller.status().brokerUrl).toBe('mqtt://broker');
    expect(eventBus.emit).toHaveBeenLastCalledWith(expect.objectContaining({ brokerUrl: 'mqtt://broker' }));
    expect(JSON.stringify(eventBus.emit.mock.calls)).not.toContain('secret');
  });

  it.each(['disconnected', 'replaced', 'failed'] as const)(
    'does not announce an obsolete READY publication after the connection is %s',
    async (outcome) => {
      const { controller, deps, eventBus } = setup();
      const input = { brokerUrl: 'mqtt://manual' };
      await controller.connect(input);
      let complete!: () => void;
      const waiting = new Promise<void>((resolve, reject) => {
        complete = () => (outcome === 'failed' ? reject(new Error('Old replay failed')) : resolve());
      });
      vi.mocked(deps.retainPublisher.republish).mockReturnValueOnce(waiting);
      const ready = controller.afterReady();
      expect(deps.retainPublisher.republish).toHaveBeenCalledTimes(2);
      await controller.disconnect();
      if (outcome !== 'disconnected') await controller.connect(input);
      eventBus.emit.mockClear();
      complete();
      await expect(ready).resolves.toBeUndefined();
      expect(eventBus.emit).not.toHaveBeenCalled();
      expect(controller.status().error).toBeUndefined();
    },
  );

  it('does not replace a reconnecting manual client with the saved automatic settings on READY', async () => {
    const { controller, deps } = setup();
    const settings = deps.settingsStore.getMqttSettings();
    deps.settingsStore.getMqttSettings = () => ({ ...settings, autoConnect: true, brokerUrl: 'mqtt://auto' });
    await controller.connect({ brokerUrl: 'mqtt://manual' });
    vi.spyOn(deps.mqttClient, 'isConnected').mockReturnValue(false);
    await controller.afterReady();
    expect(deps.mqttClient.connect).toHaveBeenCalledOnce();
    expect(deps.mqttClient.disconnect).not.toHaveBeenCalled();
  });

  it('shares the initial publication when READY arrives before subscription completes', async () => {
    const { controller, deps, eventBus } = setup(false);
    let release!: () => void;
    vi.mocked(deps.tier1Handler.subscribe).mockReturnValueOnce(
      new Promise<void>((done) => {
        release = done;
      }),
    );
    const connecting = controller.connect({ brokerUrl: 'mqtt://manual' });
    await vi.waitFor(() => expect(deps.tier1Handler.subscribe).toHaveBeenCalledOnce());
    deps.isReady = () => true;
    const ready = controller.afterReady();
    expect(deps.retainPublisher.republish).not.toHaveBeenCalled();
    release();
    await Promise.all([connecting, ready]);
    expect(deps.retainPublisher.republish).toHaveBeenCalledOnce();
    expect(eventBus.emit).toHaveBeenCalledOnce();
  });

  it('catches up once after an initial publication that started before READY', async () => {
    const { controller, deps } = setup(false);
    let release!: () => void;
    vi.mocked(deps.retainPublisher.republish).mockReturnValueOnce(
      new Promise<void>((done) => {
        release = done;
      }),
    );
    const connecting = controller.connect({ brokerUrl: 'mqtt://manual' });
    await vi.waitFor(() => expect(deps.retainPublisher.republish).toHaveBeenCalledOnce());
    deps.isReady = () => true;
    const ready = controller.afterReady();
    expect(deps.retainPublisher.republish).toHaveBeenCalledOnce();
    release();
    await Promise.all([connecting, ready]);
    expect(deps.retainPublisher.republish).toHaveBeenCalledTimes(2);
  });

  it('joins an opening connection and does not reopen a closing connection when startup completes', async () => {
    const { controller, deps } = setup();
    const opening = controller.connect({ brokerUrl: 'mqtt://manual' });
    await Promise.all([opening, controller.afterReady()]);
    const closing = controller.disconnect();
    await Promise.all([closing, controller.afterReady()]);
    expect(deps.mqttClient.connect).toHaveBeenCalledOnce();
    expect(deps.retainPublisher.republish).toHaveBeenCalledOnce();
    expect(controller.status().status).toBe('disconnected');
  });

  it('reports a failed READY publication only for the current client and clears it on recovery', async () => {
    const { controller, deps, eventBus } = setup();
    await controller.connect({ brokerUrl: 'mqtt://manual' });
    vi.mocked(deps.retainPublisher.republish).mockRejectedValueOnce(new Error('Failed to restore'));
    await expect(controller.afterReady()).rejects.toThrow('Failed to restore');
    expect(controller.status().error).toBe('Failed to restore');
    expect(eventBus.emit).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'MqttConnected', brokerUrl: 'mqtt://manual', error: 'Failed to restore' }),
    );
    await controller.afterReady();
    expect(controller.status().error).toBeUndefined();
  });

  it('publishes Lane state, subscribes, saves automatic settings and republishes before announcing', async () => {
    const { controller, calls, eventBus } = setup();
    await controller.connect({ brokerUrl: 'mqtt://broker:1883', autoConnect: true });
    expect(calls).toEqual([
      'alias ["Lane 4"]',
      'setWill ["will","offline",1,true]',
      'connect',
      `callbacks [true,{"brokerUrl":"mqtt://broker:1883","laneId":"${LANE_ID}"}]`,
      'resume hardware',
      'hardware state',
      'safety',
      'ready 1',
      'ready 2',
      'start heartbeat',
      'subscribe',
      expect.stringMatching(/^saveMqttSettings /),
      'alias [null]',
      'republish',
      'event MqttConnected',
    ]);
    expect(eventBus.emit).toHaveBeenLastCalledWith(
      expect.objectContaining({ brokerUrl: 'mqtt://broker:1883', laneId: LANE_ID, aggregateId: LANE_ID }),
    );
  });

  it('publishes on connect only the competition topics that publish then, after the ready topics', async () => {
    const { controller, calls, deps, recordAsync } = setup();
    deps.retainedTopics = [
      { scope: 'competition', publish: recordAsync('state'), clear: recordAsync('clear state') },
      ...deps.retainedTopics,
      { scope: 'assignment', publish: recordAsync('assignment'), clear: recordAsync('clear assignment') },
      {
        scope: 'competition',
        publish: recordAsync('timed target'),
        publishOnConnect: recordAsync('latest timed target'),
        clear: recordAsync('clear timed target'),
      },
    ];

    await controller.connect({ brokerUrl: 'mqtt://broker:1883' });

    expect(calls.slice(calls.indexOf('hardware state'), calls.indexOf('start heartbeat') + 1)).toEqual([
      'hardware state',
      'safety',
      'ready 1',
      'ready 2',
      'latest timed target',
      'start heartbeat',
    ]);
  });

  it('connects without a will while the hardware topic has no Lane ID', async () => {
    const { controller, calls, deps } = setup();
    deps.hardwarePublisher.getWillTopic = () => null;

    await controller.connect({ brokerUrl: 'mqtt://broker:1883' });

    expect(deps.mqttClient.setWill).not.toHaveBeenCalled();
    // A will left from an earlier connection must not be reused either.
    expect(calls.slice(0, 4)).toEqual([
      'alias ["Lane 4"]',
      'clearWill',
      'connect',
      `callbacks [true,{"brokerUrl":"mqtt://broker:1883","laneId":"${LANE_ID}"}]`,
    ]);
  });

  it('skips competition-owned states until READY and joins an identical in-flight connection', async () => {
    const { controller, calls, deps } = setup(false);
    const first = controller.connect({ brokerUrl: 'mqtt://broker:1883' });
    const second = controller.connect({ brokerUrl: 'mqtt://broker:1883' });
    await Promise.all([first, second]);
    expect(deps.mqttClient.connect).toHaveBeenCalledOnce();
    expect(calls).not.toContain('ready 1');
  });

  it('announces cancellation once and releases identical and queued requests', async () => {
    const { controller, deps, eventBus } = setup();
    let cancel!: () => void;
    vi.mocked(deps.mqttClient.connect).mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          cancel = () => reject(new Error('Connection failed', { cause: new MqttConnectCancelled() }));
        }),
    );
    vi.mocked(deps.mqttClient.disconnect).mockImplementationOnce(async () => cancel());
    const input = { brokerUrl: 'mqtt://first:1883' };
    const first = controller.connect(input);
    expect(controller.connect(input)).toBe(first);
    const queued = controller.connect({ brokerUrl: 'mqtt://second:1883' });
    await controller.disconnect();
    await expect(first).rejects.toThrow('Connection failed');
    await queued;
    expect(eventBus.emit).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).toHaveBeenNthCalledWith(1, expect.objectContaining({ type: 'MqttDisconnected' }));
    expect(eventBus.emit).toHaveBeenNthCalledWith(2, expect.objectContaining({ type: 'MqttConnected' }));
    expect(deps.mqttClient.disconnect).toHaveBeenCalledOnce();
    expect(controller.status().error).toBeUndefined();
    await controller.connect(input);
    expect(deps.mqttClient.connect).toHaveBeenCalledTimes(3);
  });
  it('finishes connecting before disconnecting and does not join a connect across a disconnect', async () => {
    const { controller, calls, deps } = setup();
    const input = { brokerUrl: 'mqtt://broker:1883' };
    const first = controller.connect(input);
    const disconnect = controller.disconnect();
    const next = controller.connect(input);
    await Promise.all([first, disconnect, next]);

    expect(deps.mqttClient.connect).toHaveBeenCalledTimes(2);
    expect(calls.filter((call) => call.startsWith('event '))).toEqual([
      'event MqttConnected',
      'event MqttDisconnected',
      'event MqttConnected',
    ]);
    expect(controller.status().status).toBe('connected');
  });

  it('closes the reconnecting session before a switch and honors a disconnect during that switch', async () => {
    const { controller, deps, calls } = setup();
    await controller.connect({ brokerUrl: 'mqtt://first' });
    calls.length = 0;
    const status = vi.spyOn(deps.mqttClient, 'isConnected').mockReturnValue(false);
    const switching = controller.connect({ brokerUrl: 'mqtt://next' });
    const closing = controller.disconnect();
    status.mockRestore();
    await Promise.all([switching, closing]);
    expect(calls.filter((call) => ['manual disconnect', 'disconnect', 'connect'].includes(call))).toEqual([
      'manual disconnect',
      'disconnect',
      'connect',
      'manual disconnect',
      'disconnect',
    ]);
    expect(calls.at(-1)).toBe('event MqttDisconnected');
    expect(controller.status().status).toBe('disconnected');
  });

  it.each(['offline', 'unsubscribe', 'record', 'close'] as const)(
    'finishes disconnect after a failed %s step',
    async (step) => {
      const { controller, deps, eventBus } = setup();
      const input = { brokerUrl: 'mqtt://broker' };
      await controller.connect(input);
      const failure = new Error(`${step} failed`);
      const steps = {
        offline: deps.hardwarePublisher.publishOfflineState,
        unsubscribe: deps.tier1Handler.unsubscribe,
        record: deps.retainPublisher.recordManualDisconnect,
        close: deps.mqttClient.disconnect,
      };
      vi.mocked(steps[step]).mockRejectedValueOnce(failure);
      const pending = controller.disconnect();
      expect(controller.disconnect()).toBe(pending);
      await expect(pending).rejects.toBe(failure);
      for (const action of Object.values(steps)) expect(action).toHaveBeenCalledOnce();
      expect(deps.mqttClient.disconnect).toHaveBeenCalledWith(step === 'offline');
      expect(controller.status().error).toBe(failure.message);
      expect(eventBus.emit).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'MqttDisconnected', reason: failure.message }),
      );
      await controller.connect(input);
      expect(controller.status().error).toBeUndefined();
    },
  );

  it('keeps the first failure when a broker change cannot finish the old connection', async () => {
    const { controller, deps, eventBus } = setup();
    await controller.connect({ brokerUrl: 'mqtt://broker' });
    const failure = new Error('offline refused');
    vi.mocked(deps.hardwarePublisher.publishOfflineState).mockRejectedValueOnce(failure);
    vi.mocked(deps.tier1Handler.unsubscribe).mockRejectedValueOnce(new Error('unsubscribe refused'));
    await expect(controller.connect({ brokerUrl: 'mqtt://other' })).rejects.toBe(failure);
    expect(deps.hardwarePublisher.publishOfflineState).toHaveBeenCalledOnce();
    expect(deps.retainPublisher.recordManualDisconnect).toHaveBeenCalledOnce();
    expect(deps.mqttClient.disconnect).toHaveBeenCalledExactlyOnceWith(true);
    expect(deps.mqttClient.connect).toHaveBeenCalledOnce();
    expect(controller.status()).toMatchObject({ status: 'disconnected', error: failure.message });
    expect(eventBus.emit).toHaveBeenCalledTimes(2);
  });

  it('preserves the initial connection error and tears down once when a disconnect is waiting for it', async () => {
    const { controller, deps, eventBus } = setup();
    vi.mocked(deps.retainPublisher.republish).mockRejectedValueOnce(new Error('replay failed'));
    vi.mocked(deps.hardwarePublisher.publishOfflineState).mockRejectedValueOnce(new Error('offline refused'));
    const connecting = controller.connect({ brokerUrl: 'mqtt://broker' });
    const closing = controller.disconnect();
    await expect(connecting).rejects.toThrow('replay failed');
    await closing;
    expect(deps.mqttClient.disconnect).toHaveBeenCalledExactlyOnceWith(true);
    expect(controller.status()).toMatchObject({ status: 'disconnected', error: 'replay failed' });
    expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: 'MqttDisconnected', reason: 'replay failed' }),
    );
  });

  it('reports the last connection error until a later connection succeeds', async () => {
    const { controller, deps, calls } = setup();
    vi.mocked(deps.retainPublisher.republish).mockRejectedValueOnce(new Error('score replay failed'));
    await expect(controller.connect({ brokerUrl: 'mqtt://broker:1883' })).rejects.toThrow('score replay failed');
    expect(calls.slice(-6)).toEqual([
      'stop heartbeat',
      'hardware offline',
      'unsubscribe',
      'manual disconnect',
      'disconnect',
      'event MqttDisconnected',
    ]);
    expect(controller.status()).toEqual({
      status: 'disconnected',
      brokerUrl: '',
      laneId: LANE_ID,
      error: 'score replay failed',
    });
    await controller.connect({ brokerUrl: 'mqtt://broker:1883' });
    expect(controller.status()).toEqual({
      status: 'connected',
      brokerUrl: 'mqtt://broker:1883',
      laneId: LANE_ID,
    });
  });
});
