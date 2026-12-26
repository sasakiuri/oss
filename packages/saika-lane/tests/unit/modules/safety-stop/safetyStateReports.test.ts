// SPDX-License-Identifier: Apache-2.0
import type { BrowserWindow } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { LaneSafetyStatePublisher } from '@/main/modules/mqtt/application/LaneSafetyStatePublisher';
import { mqttEventForwarding } from '@/main/modules/mqtt/application/mqttEventForwarding';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import { LaneSafetyStopService } from '@/main/modules/safety-stop/application/LaneSafetyStopService';
import type { ILaneSafetyStopRepository } from '@/main/modules/safety-stop/domain/ILaneSafetyStopRepository';
import type { LaneSafetyStopState } from '@/main/modules/safety-stop/domain/LaneSafetyStopState';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { ContractEventForwarder } from '@/main/shared-infra/ipc/ContractEventForwarder';
import { eventsContract } from '@/shared/ipc/contracts';

import { flushPromises } from '../../../helpers/flushPromises';

const mockLogger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => mockLogger,
}));

const LANE_ID = '11111111-1111-4111-8111-111111111111';
const STOP_ID = '77777777-7777-4777-8777-777777777777';
const COMPETITION_ID = '22222222-2222-4222-8222-222222222222';
const stop = {
  safetyStopId: STOP_ID,
  reason: 'Person forward of firing line',
  issuedBy: 'CRO One',
  issuedAt: new Date('2026-09-01T01:00:00.000Z'),
};
const clearance = {
  safetyStopId: STOP_ID,
  clearanceReason: 'Range checked',
  clearedBy: 'CRO One',
  clearedAt: new Date('2026-09-01T01:05:00.000Z'),
  confirmedSafe: true as const,
};

/** Wires the safety latch to its renderer event and its retained MQTT state as the Lane does. */
function lane(options: { failFirstStop?: boolean; failPublish?: boolean } = {}) {
  let current: LaneSafetyStopState | null = null;
  let failStop = options.failFirstStop ?? false;
  const repository: ILaneSafetyStopRepository = {
    getCurrent: () => current,
    appendStopped: (state) => {
      if (failStop) {
        failStop = false;
        throw new Error('database or disk is full');
      }
      current = state;
    },
    appendTimerFrozen: (_id, snapshot) => {
      current = current!.withTimerSnapshot(snapshot);
    },
    appendCleared: (state) => {
      current = state;
    },
  };
  const eventBus = new TypedEventBus();
  const sent: unknown[] = [];
  const window = {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, payload: unknown) => {
        if (channel === eventsContract.channels.safetyStopChanged) sent.push(payload);
      },
    },
  } as unknown as BrowserWindow;
  new ContractEventForwarder(eventBus, window, mqttEventForwarding).start();
  const published: { topic: string; payload: string; options: unknown }[] = [];
  const mqttClient = {
    isConnected: () => true,
    publish: vi.fn(async (topic: string, payload: string, publishOptions: unknown) => {
      if (options.failPublish) throw new Error('broker offline');
      published.push({ topic, payload, options: publishOptions });
    }),
  } as unknown as IMqttClientService;
  const freeze = vi.fn().mockResolvedValue({
    competitionId: COMPETITION_ID,
    remainingSeconds: 287,
    totalSeconds: 600,
    frozenAt: new Date('2026-09-01T01:00:01.000Z'),
  });
  const service = new LaneSafetyStopService(repository, { freeze }, eventBus);
  const publisher = new LaneSafetyStatePublisher(mqttClient, eventBus, { laneId: () => LANE_ID }, service);
  return { service, publisher, sent, published };
}

const stopped = {
  status: 'STOPPED',
  safetyStopId: STOP_ID,
  reason: 'Person forward of firing line',
  stoppedBy: 'CRO One',
  stoppedAt: '2026-09-01T01:00:00.000Z',
  timerSnapshot: null,
  clearedBy: null,
  clearanceReason: null,
  clearedAt: null,
};
const frozen = {
  ...stopped,
  timerSnapshot: {
    competitionId: COMPETITION_ID,
    remainingSeconds: 287,
    totalSeconds: 600,
    frozenAt: '2026-09-01T01:00:01.000Z',
  },
};

describe('Lane safety state reports', () => {
  it('reports a recorded STOP, its frozen timer and the clearance to the renderer and on MQTT', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-01T01:00:02.000Z'));
    try {
      const { service, sent, published } = lane();
      await service.activate(stop);
      await service.clear(clearance);
      await flushPromises();
      const cleared = {
        ...frozen,
        status: 'CLEAR',
        clearedBy: 'CRO One',
        clearanceReason: 'Range checked',
        clearedAt: '2026-09-01T01:05:00.000Z',
      };
      expect(sent).toEqual([stopped, frozen, cleared]);
      expect(published.map((publication) => publication.topic)).toEqual([
        `saika/lane/${LANE_ID}/safety/state`,
        `saika/lane/${LANE_ID}/safety/state`,
        `saika/lane/${LANE_ID}/safety/state`,
      ]);
      expect(published.at(-1)).toEqual({
        topic: `saika/lane/${LANE_ID}/safety/state`,
        payload: JSON.stringify({ laneId: LANE_ID, ...cleared, publishedAt: '2026-09-01T01:00:02.000Z' }),
        options: { qos: 1, retain: true },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports an unrecorded STOP request to the renderer only, and the recorded STOP after a retry', async () => {
    const { service, sent, published } = lane({ failFirstStop: true });
    await expect(service.activate(stop)).rejects.toMatchObject({
      code: 'STOP_REQUEST_UNRECORDED',
      message: 'Stop request unrecorded. Equipment status is unknown. Follow the venue emergency procedure.',
    });
    await flushPromises();
    expect(sent).toEqual([{ ...stopped, status: 'STOP_REQUEST_UNRECORDED' }]);
    expect(published).toEqual([]);

    await service.activate(stop);
    await flushPromises();
    expect(sent.slice(1)).toEqual([stopped, frozen]);
    expect(published.map((publication) => JSON.parse(publication.payload).status)).toEqual(['STOPPED', 'STOPPED']);
  });

  it('catches and logs event-driven MQTT publication failures without unhandled rejections', async () => {
    vi.clearAllMocks();
    const { service } = lane({ failPublish: true });

    await service.activate(stop);

    await vi.waitFor(() => {
      expect(mockLogger.error).toHaveBeenCalledWith('[LaneSafetyStatePublisher] Failed to publish state', 'mqtt', {
        error: 'broker offline',
      });
    });
  });
});
