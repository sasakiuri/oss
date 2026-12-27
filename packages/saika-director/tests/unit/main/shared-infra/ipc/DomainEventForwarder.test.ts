import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { nextLanePatchSequence } from '@/main/modules/lane-control/application/LaneControlUpdatedTransformer';
import { DomainEventForwarder } from '@/main/shared-infra/ipc/DomainEventForwarder';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import { laneControlModule } from '@/main/modules/lane-control/laneControl.module';
import { mqttEventForwarding } from '@/main/modules/mqtt/application/mqttEventForwarding';
import type { LaneTimerTick, LaneTimerExpired, LaneControlUpdated } from '@/main/modules/lane-control';
import type { LaneConnected } from '@/main/modules/mqtt';
import { eventsContract } from '@/shared/ipc/contracts';
import { InMemoryLaneControlRepository } from '../../../../helpers/InMemoryLaneControlRepository';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));

function laneUpdate(overrides: Partial<LaneControlUpdated> = {}): LaneControlUpdated {
  return {
    type: 'LaneControlUpdated',
    timestamp: Date.now(),
    laneId: 'lane-1',
    channel: 1,
    playerName: 'Test Player',
    affiliation: 'Test Affiliation',
    phase: 'ACTIVE',
    remainingTime: 2700,
    shotNumber: 10,
    lastScore: 10.5,
    lastShotTime: Date.now(),
    seriesScores: [100, 95.5, 0, 0, 0, 0],
    totalScore: 195.5,
    recentShots: [10.5, 10.0, 9.5],
    matchShots: [],
    stageIndex: 1,
    seriesIndex: 0,
    roundType: 'Qualification' as const,
    unifiedPhase: 'ACTIVE',
    stageName: 'Series 1',
    stage1Total: 0,
    stage2Total: 0,
    eliminated: false,
    eliminationRank: null,
    ...overrides,
  };
}

function forwardingRules() {
  const output = laneControlModule.register({
    laneControlRepository: new InMemoryLaneControlRepository(),
    eventBus: new TypedEventBus(),
    queryBus: new QueryBus(),
    ipcRouter: new IpcRouter(() => true),
  });
  if (!output?.eventForwarding) throw new Error('Missing Lane forwarding rules');
  return [...mqttEventForwarding, ...output.eventForwarding];
}

describe('DomainEventForwarder', () => {
  let bus: TypedEventBus;
  const broadcast = vi.fn<(channel: string, data: unknown) => void>();
  let forwarder: DomainEventForwarder;

  beforeEach(() => {
    bus = new TypedEventBus();
    vi.spyOn(bus, 'on');
    forwarder = new DomainEventForwarder(bus, { broadcast }, forwardingRules());
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('start()', () => {
    it('should register listeners for all domain events on EventBus', () => {
      forwarder.start();

      const expectedEventTypes = [
        'LaneConnected',
        'MqttConnectionError',
        'MqttControlStateChanged',
        'FiringWindowViolationDetected',
        'ShotObservationEvidenceObserved',
        'LaneTimerTick',
        'LaneTimerExpired',
        'LaneControlUpdated',
      ];

      expect(bus.on).toHaveBeenCalledTimes(expectedEventTypes.length);

      expectedEventTypes.forEach((eventType) => {
        expect(bus.on).toHaveBeenCalledWith(eventType, expect.any(Function));
      });
    });

    it('should prevent multiple start() calls (guard against duplicate listeners)', () => {
      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      forwarder.start();
      const firstCallCount = vi.mocked(bus.on).mock.calls.length;

      forwarder.start();
      const secondCallCount = vi.mocked(bus.on).mock.calls.length;

      expect(secondCallCount).toBe(firstCallCount);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        '[WARN] [DomainEventForwarder] Already started. Ignoring duplicate start() call.',
      );

      consoleWarnSpy.mockRestore();
    });

    it('should allow start() after stop()', () => {
      forwarder.start();
      const firstCallCount = vi.mocked(bus.on).mock.calls.length;

      forwarder.stop();
      forwarder.start();

      const secondCallCount = vi.mocked(bus.on).mock.calls.length;

      expect(secondCallCount).toBe(firstCallCount * 2);
    });
  });

  describe('LaneControlUpdated event forwarding with diff calculation', () => {
    it('should send full data on first LaneControlUpdated event', () => {
      forwarder.start();

      const laneControlEvent: LaneControlUpdated = laneUpdate();

      bus.emit(laneControlEvent);

      expect(broadcast).toHaveBeenCalledTimes(1);
      expect(broadcast).toHaveBeenCalledWith(eventsContract.channels.laneControlUpdated, {
        laneId: 'lane-1',
        channel: 1,
        playerName: 'Test Player',
        affiliation: 'Test Affiliation',
        phase: 'ACTIVE',
        remainingTime: 2700,
        shotNumber: 10,
        lastScore: 10.5,
        lastShotTime: laneControlEvent.lastShotTime,
        seriesScores: [100, 95.5, 0, 0, 0, 0],
        totalScore: 195.5,
        recentShots: [10.5, 10.0, 9.5],
        matchShots: [],
        stageIndex: 1,
        seriesIndex: 0,
        roundType: 'Qualification',
        unifiedPhase: 'ACTIVE',
        stageName: 'Series 1',
        stage1Total: 0,
        stage2Total: 0,
        eliminated: false,
        eliminationRank: null,
      });
    });

    it('should send diff patch on subsequent LaneControlUpdated events with changes', () => {
      forwarder.start();

      const firstEvent: LaneControlUpdated = laneUpdate({
        lastShotTime: 1000,
      });

      const secondEvent: LaneControlUpdated = laneUpdate({
        remainingTime: 2699,
        shotNumber: 11,
        lastScore: 9.5,
        lastShotTime: 2000,
        seriesScores: [100, 105.0, 0, 0, 0, 0],
        totalScore: 205.0,
        recentShots: [10.5, 10.0, 9.5, 9.5],
      });

      bus.emit(firstEvent);
      bus.emit(secondEvent);

      expect(broadcast).toHaveBeenCalledTimes(2);

      const secondCall = broadcast.mock.calls[1]!;
      expect(secondCall[0]).toBe(eventsContract.channels.laneControlPatched);
      expect(secondCall[1]).toMatchObject({
        laneId: 'lane-1',
        seq: 1,
        patch: {
          remainingTime: 2699,
          shotNumber: 11,
          lastScore: 9.5,
          lastShotTime: 2000,
          seriesScores: [100, 105.0, 0, 0, 0, 0],
          totalScore: 205.0,
          recentShots: [10.5, 10.0, 9.5, 9.5],
        },
      });
    });

    it('should not send anything when LaneControlUpdated has no changes', () => {
      forwarder.start();

      const firstEvent: LaneControlUpdated = laneUpdate({
        lastShotTime: 1000,
      });

      const secondEvent: LaneControlUpdated = {
        ...firstEvent,
        timestamp: Date.now() + 1000,
      };

      bus.emit(firstEvent);
      bus.emit(secondEvent);

      expect(broadcast).toHaveBeenCalledTimes(1);
    });

    it('should handle multiple lanes independently', () => {
      forwarder.start();

      const lane1Event: LaneControlUpdated = laneUpdate({
        playerName: 'Player 1',
        affiliation: 'Affiliation 1',
        shotNumber: 5,
        lastScore: 10.0,
        lastShotTime: 1000,
        seriesScores: [50, 0, 0, 0, 0, 0],
        totalScore: 50,
        recentShots: [10.0],
      });

      const lane2Event: LaneControlUpdated = laneUpdate({
        laneId: 'lane-2',
        channel: 2,
        playerName: 'Player 2',
        affiliation: 'Affiliation 2',
        remainingTime: 600,
        shotNumber: 0,
        lastScore: null,
        lastShotTime: null,
        seriesScores: [0, 0, 0, 0, 0, 0],
        totalScore: 0,
        recentShots: [],
      });

      bus.emit(lane1Event);
      bus.emit(lane2Event);
      expect(broadcast).toHaveBeenCalledTimes(2);
      for (const event of [lane1Event, lane2Event]) {
        bus.emit({ ...event, shotNumber: event.shotNumber + 1 });
        expect(broadcast).toHaveBeenLastCalledWith(
          eventsContract.channels.laneControlPatched,
          expect.objectContaining({ laneId: event.laneId, seq: 1 }),
        );
      }
    });

    it('should increment sequence number for each patch', () => {
      forwarder.start();

      const createEvent = (shotNumber: number): LaneControlUpdated =>
        laneUpdate({
          shotNumber,
          lastScore: 10.0,
          lastShotTime: 1000 + shotNumber,
          seriesScores: [100, 0, 0, 0, 0, 0],
          totalScore: 100,
          recentShots: [10.0],
        });

      bus.emit(createEvent(1));
      bus.emit(createEvent(2)); // seq: 1
      bus.emit(createEvent(3)); // seq: 2
      bus.emit(createEvent(4)); // seq: 3

      expect(broadcast).toHaveBeenCalledTimes(4);

      const calls = broadcast.mock.calls;
      expect(calls[1]![1]).toMatchObject({ seq: 1 });
      expect(calls[2]![1]).toMatchObject({ seq: 2 });
      expect(calls[3]![1]).toMatchObject({ seq: 3 });
    });
  });

  it('wraps the patch sequence at 0xffffffff', () => {
    expect(nextLanePatchSequence(0xfffffffd)).toBe(0xfffffffe);
    expect(nextLanePatchSequence(0xfffffffe)).toBe(0);
    expect(nextLanePatchSequence(0)).toBe(1);
  });

  describe('Other event forwarding', () => {
    it('should forward LaneConnected event', () => {
      forwarder.start();

      const event: LaneConnected = {
        type: 'LaneConnected',
        timestamp: Date.now(),
        laneId: '11111111-1111-4111-8111-111111111111',
        channel: 3,
      };

      bus.emit(event);

      expect(broadcast).toHaveBeenCalledWith(eventsContract.channels.laneConnected, { channel: 3 });
    });

    it('should forward multiple LaneConnected events', () => {
      forwarder.start();

      bus.emit({ type: 'LaneConnected', timestamp: Date.now(), laneId: 'lane-1', channel: 1 } satisfies LaneConnected);
      bus.emit({ type: 'LaneConnected', timestamp: Date.now(), laneId: 'lane-2', channel: 2 } satisfies LaneConnected);

      expect(broadcast).toHaveBeenCalledTimes(2);
    });

    it('should forward LaneTimerTick event', () => {
      forwarder.start();

      const event: LaneTimerTick = {
        type: 'LaneTimerTick',
        timestamp: Date.now(),
        laneId: 'lane-1',
        remainingTime: 2699,
        phase: 'ACTIVE',
      };

      bus.emit(event);

      expect(broadcast).toHaveBeenCalledWith(eventsContract.channels.laneTimerTick, {
        laneId: 'lane-1',
        remainingTime: 2699,
        phase: 'ACTIVE',
      });
    });

    it('should forward LaneTimerExpired event', () => {
      forwarder.start();

      const event: LaneTimerExpired = {
        type: 'LaneTimerExpired',
        timestamp: Date.now(),
        laneId: 'lane-1',
        phase: 'ACTIVE',
      };

      bus.emit(event);

      expect(broadcast).toHaveBeenCalledWith(eventsContract.channels.laneTimerExpired, {
        laneId: 'lane-1',
        phase: 'ACTIVE',
      });
    });
  });

  describe('stop()', () => {
    it('should call all unsubscribers', () => {
      const unsubscribe = vi.fn();
      const rules = forwardingRules();
      const tracked = new DomainEventForwarder({ on: () => unsubscribe, emit: vi.fn() }, { broadcast }, rules);
      tracked.start();
      tracked.stop();
      expect(unsubscribe).toHaveBeenCalledTimes(rules.length);
      tracked.stop();
      expect(unsubscribe).toHaveBeenCalledTimes(rules.length);
    });

    it('should clear diff calculator state', () => {
      forwarder.start();

      const event: LaneControlUpdated = laneUpdate({
        lastShotTime: 1000,
        seriesScores: [100, 0, 0, 0, 0, 0],
        totalScore: 100,
        recentShots: [10.5],
      });

      bus.emit(event);

      forwarder.stop();

      forwarder.start();
      bus.emit(event);

      const calls = broadcast.mock.calls;
      const lastCall = calls[calls.length - 1]!;
      expect(lastCall[0]).toBe(eventsContract.channels.laneControlUpdated);
    });

    it('should clear sequence numbers', () => {
      forwarder.start();

      const event: LaneControlUpdated = laneUpdate({
        lastShotTime: 1000,
        seriesScores: [100, 0, 0, 0, 0, 0],
        totalScore: 100,
        recentShots: [10.5],
      });

      bus.emit(event);
      bus.emit({ ...event, shotNumber: 11, lastShotTime: 2000 });

      forwarder.stop();
      forwarder.start();

      bus.emit(event);
      bus.emit({ ...event, shotNumber: 11, lastShotTime: 2000 });

      const calls = broadcast.mock.calls;
      expect(calls[3]![1]).toMatchObject({ seq: 1 });
    });

    it('should be safe to call stop() without start()', () => {
      expect(() => forwarder.stop()).not.toThrow();
    });

    it('should be safe to call stop() multiple times', () => {
      forwarder.start();
      forwarder.stop();
      expect(() => forwarder.stop()).not.toThrow();
    });

    it('should not broadcast events after stop()', () => {
      forwarder.start();
      const event: LaneConnected = { type: 'LaneConnected', timestamp: 1, laneId: 'lane-1', channel: 1 };
      bus.emit(event);
      forwarder.stop();
      bus.emit(event);
      expect(broadcast).toHaveBeenCalledTimes(1);
    });
  });

  describe('error resilience', () => {
    it('should continue forwarding other events if broadcast throws', () => {
      broadcast.mockImplementationOnce(() => {
        throw new Error('Broadcast failed');
      });
      forwarder.start();
      const event: LaneConnected = { type: 'LaneConnected', timestamp: 1, laneId: 'lane-1', channel: 1 };
      const subscription = vi.mocked(bus.on).mock.calls.find(([name]) => name === 'LaneConnected');
      if (!subscription) throw new Error('LaneConnected was not subscribed');
      expect(() => subscription[1](event)).toThrow('Broadcast failed');
      expect(() => bus.emit(event)).not.toThrow();
      expect(broadcast).toHaveBeenCalledTimes(2);
    });
  });
});
