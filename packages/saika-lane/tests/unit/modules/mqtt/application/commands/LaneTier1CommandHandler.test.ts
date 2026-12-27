// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('@/main/shared-infra/errors/ErrorCatalog', () => ({
  ErrorCatalog: {
    createError: (code: string, metadata?: Record<string, unknown>) => {
      const err = new Error(metadata?.detail ? `${code}: ${metadata.detail}` : code);
      (err as unknown as { code: string }).code = code;
      return err;
    },
  },
}));

import type { ICompetitionShootOffControl } from '@/main/modules/competition-shoot-off';
import { DirectorMembership, LaneAssignments } from '@/main/modules/lane-assignment';
import { StoredLaneAssignment } from '@/main/modules/lane-assignment/infra/StoredLaneAssignment';
import type { BroadcastCommandHandler } from '@/main/modules/mqtt/application/commands/BroadcastCommandHandler';
import { CommandIdempotencyGuard } from '@/main/modules/mqtt/application/commands/CommandIdempotencyGuard';
import { LaneCommandProcessor } from '@/main/modules/mqtt/application/commands/LaneCommandProcessor';
import { LaneTier1CommandHandler } from '@/main/modules/mqtt/application/commands/LaneTier1CommandHandler';
import type { PerLaneCommandHandler } from '@/main/modules/mqtt/application/commands/PerLaneCommandHandler';
import type { CompetitionStateSubscriber } from '@/main/modules/mqtt/application/CompetitionStateSubscriber';
import type { LaneSafetyStatePublisher } from '@/main/modules/mqtt/application/LaneSafetyStatePublisher';
import type { RetainPublisher } from '@/main/modules/mqtt/application/RetainPublisher';
import type { RpcRequestHandler } from '@/main/modules/mqtt/application/RpcRequestHandler';
import { CommandAuthorizationPolicy } from '@/main/modules/mqtt/domain/CommandAuthorizationPolicy';
import { LaneSafetyStopState, type ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { ITimedTargetControl } from '@/main/modules/timed-target';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { flushPromises } from '../../../../../helpers/flushPromises';
import { createMockMqttClient, createMockStorage } from '../../../../../helpers/mockDependencies';

function createMockBroadcastHandler(): BroadcastCommandHandler {
  return {
    subscribeToCompetition: vi.fn().mockResolvedValue(undefined),
    unsubscribeFromCompetition: vi.fn().mockResolvedValue(undefined),
  } as unknown as BroadcastCommandHandler;
}

function createMockPerLaneHandler(): PerLaneCommandHandler {
  return {
    subscribeToCompetition: vi.fn().mockResolvedValue(undefined),
    unsubscribeFromCompetition: vi.fn().mockResolvedValue(undefined),
  } as unknown as PerLaneCommandHandler;
}

function createMockRpcHandler(): RpcRequestHandler {
  return {
    subscribe: vi.fn().mockResolvedValue(undefined),
    unsubscribe: vi.fn().mockResolvedValue(undefined),
  } as unknown as RpcRequestHandler;
}

function createMockCompetitionStateSubscriber(): CompetitionStateSubscriber {
  return {
    subscribe: vi.fn().mockResolvedValue(undefined),
    unsubscribe: vi.fn().mockResolvedValue(undefined),
  } as unknown as CompetitionStateSubscriber;
}

const LANE_ID = 'a1111111-1111-4111-a111-111111111111';
const COMPETITION_ID = 'b2222222-2222-4222-a222-222222222222';

function buildCommand(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    commandId: 'c3333333-3333-4333-a333-333333333333',
    issuedBy: 'director',
    issuedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('LaneTier1CommandHandler', () => {
  let mqttClient: ReturnType<typeof createMockMqttClient>;
  let guard: CommandIdempotencyGuard;
  let broadcastHandler: BroadcastCommandHandler;
  let perLaneHandler: PerLaneCommandHandler;
  let rpcHandler: RpcRequestHandler;
  let competitionStateSubscriber: CompetitionStateSubscriber;
  let retainPublisher: RetainPublisher;
  let assignments: LaneAssignments;
  let storage: ReturnType<typeof createMockStorage>;
  let shootOffControl: ICompetitionShootOffControl;
  let safetyStopControl: ILaneSafetyStopControl;
  let safetyStatePublisher: LaneSafetyStatePublisher;
  let timedTargetControl: ITimedTargetControl;
  let membership: DirectorMembership;
  let eventBus: TypedEventBus;
  let onChange: ReturnType<typeof vi.fn<(event: unknown) => void>>;
  let startupReady: boolean;
  let handler: LaneTier1CommandHandler;

  beforeEach(() => {
    startupReady = true;
    mqttClient = createMockMqttClient();
    guard = new CommandIdempotencyGuard();
    broadcastHandler = createMockBroadcastHandler();
    perLaneHandler = createMockPerLaneHandler();
    rpcHandler = createMockRpcHandler();
    competitionStateSubscriber = createMockCompetitionStateSubscriber();
    retainPublisher = {
      clearCompetitionTopics: vi.fn().mockResolvedValue(undefined),
    } as unknown as RetainPublisher;
    storage = createMockStorage();
    assignments = new LaneAssignments(new StoredLaneAssignment(storage), async () => null);
    shootOffControl = {
      open: vi.fn(),
      close: vi.fn(),
      getState: vi.fn().mockReturnValue(null),
      canAcceptShot: vi.fn().mockReturnValue(false),
      recordShot: vi.fn(),
    } as unknown as ICompetitionShootOffControl;
    const stoppedState = LaneSafetyStopState.create({
      safetyStopId: 'd4444444-4444-4444-a444-444444444444',
      status: 'STOPPED',
      reason: 'Unsafe condition',
      stoppedBy: 'director',
      stoppedAt: new Date('2026-09-02T00:00:00.000Z'),
    });
    safetyStopControl = {
      activate: vi.fn().mockResolvedValue(stoppedState),
      clear: vi.fn().mockResolvedValue(stoppedState),
      getState: vi.fn().mockReturnValue(stoppedState),
      isStopped: vi.fn().mockReturnValue(true),
    };
    safetyStatePublisher = {
      publishCurrentState: vi.fn().mockResolvedValue(undefined),
    } as unknown as LaneSafetyStatePublisher;
    timedTargetControl = {
      enforcementMode: 'REQUIRED',
      start: vi.fn(),
      cancel: vi.fn(),
      getState: vi.fn().mockReturnValue(null),
      tryAcceptShot: vi.fn(),
      restore: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ITimedTargetControl;
    eventBus = new TypedEventBus();
    onChange = vi.fn();
    eventBus.on('DirectorMembershipChanged', onChange);
    membership = new DirectorMembership(storage, eventBus);
    handler = new LaneTier1CommandHandler({
      mqttClient,
      processor: new LaneCommandProcessor({
        mqttClient,
        idempotencyGuard: guard,
        commandAuthorization: new CommandAuthorizationPolicy(),
        laneIdentity: { laneId: () => LANE_ID },
        isReady: () => startupReady,
        latches: {
          safetyStop: safetyStopControl,
          interruptions: { get: () => null },
          reserveTransfer: { assertMutationAllowed: vi.fn() },
        },
      }),
      broadcastHandler,
      perLaneHandler,
      rpcHandler,
      competitionStateSubscriber,
      competitionCueSubscriber: {
        subscribe: vi.fn().mockResolvedValue(undefined),
        unsubscribe: vi.fn().mockResolvedValue(undefined),
      },
      retainPublisher,
      membership,
      laneIdentity: { laneId: () => LANE_ID },
      safetyStopControl,
      safetyStatePublisher,
      competitionShootOffControl: shootOffControl,
      timedTargetControl,
    });
  });

  async function sendMessage(action: string, payload: Record<string, unknown>): Promise<void> {
    await handler.subscribe();
    const topic = `saika/lane/${LANE_ID}/command/${action}`;
    mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(payload)));
    await flushPromises();
  }

  it('rejects join-competition while startup is ERROR', async () => {
    startupReady = false;
    await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
    expect(membership.snapshot.competitionId).toBeNull();
    expect(competitionStateSubscriber.subscribe).not.toHaveBeenCalled();
    const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]);
    expect(ack).toMatchObject({ status: 'error', error: { message: expect.stringContaining('not READY') } });
  });

  it.each(['leave-competition', 'probe-clock', 'activate-safety-stop', 'clear-safety-stop'])(
    'continues to accept %s while startup is ERROR',
    async (action) => {
      startupReady = false;
      if (action === 'leave-competition') membership.setCompetitionId(COMPETITION_ID);
      await sendMessage(
        action,
        buildCommand({
          competitionId: COMPETITION_ID,
          directorSentAt: new Date().toISOString(),
          safetyStopId: 'd4444444-4444-4444-a444-444444444444',
          reason: 'Unsafe condition',
          clearanceReason: 'Confirmed safe',
          confirmedSafe: true,
        }),
      );
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]);
      expect(ack.status).toBe('done');
      expect(membership.snapshot.competitionId).toBeNull();
    },
  );

  it('subscribes to tier1 command topic', async () => {
    await handler.subscribe();

    expect(mqttClient.subscribe).toHaveBeenCalledWith(`saika/lane/${LANE_ID}/command/+`, 1);
  });

  it('unsubscribes from tier1 command topic', async () => {
    await handler.subscribe();
    await handler.unsubscribe();

    expect(mqttClient.unsubscribe).toHaveBeenCalledWith(`saika/lane/${LANE_ID}/command/+`);
  });

  it('registers the command listener before it subscribes', async () => {
    await handler.subscribe();
    const [subscribedAt] = vi.mocked(mqttClient.subscribe).mock.invocationCallOrder;
    const [listenedAt] = vi.mocked(mqttClient.onMessage).mock.invocationCallOrder;
    expect(listenedAt).toBeLessThan(subscribedAt!);
  });

  it('ignores an UNSUBSCRIBE failure even while connected', async () => {
    await handler.subscribe();
    vi.mocked(mqttClient.unsubscribe).mockRejectedValueOnce(new Error('unsubscribe failed'));
    await expect(handler.unsubscribe()).resolves.toBeUndefined();
    expect(mqttClient.isConnected()).toBe(true);
    await handler.unsubscribe();
    expect(mqttClient.unsubscribe).toHaveBeenCalledOnce();
  });

  describe('overlapping membership requests', () => {
    async function startJoin() {
      let complete!: () => void;
      vi.mocked(rpcHandler.subscribe).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            complete = resolve;
          }),
      );
      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
      expect(rpcHandler.subscribe).toHaveBeenCalledWith(COMPETITION_ID);
      expect(handler.competitionId).toBeNull();
      return complete;
    }

    it('admits only the first competition while its subscriptions are pending', async () => {
      const complete = await startJoin();
      mqttClient.emitMessage(
        `saika/lane/${LANE_ID}/command/join-competition`,
        Buffer.from(
          JSON.stringify(
            buildCommand({
              competitionId: 'f6666666-6666-4666-a666-666666666666',
              commandId: 'd4444444-4444-4444-a444-444444444444',
            }),
          ),
        ),
      );
      await flushPromises();
      complete();
      await flushPromises();
      expect(competitionStateSubscriber.subscribe).toHaveBeenCalledOnce();
      expect(membership.snapshot).toEqual({ competitionId: COMPETITION_ID, revision: 1 });
      expect(JSON.parse(mqttClient.publish.mock.calls.at(-1)![1])).toMatchObject({
        status: 'error',
        error: { code: 'MQTT_ALREADY_IN_COMPETITION' },
      });
    });

    it('applies a leave received during a join after the membership has been recorded', async () => {
      const complete = await startJoin();
      mqttClient.emitMessage(
        `saika/lane/${LANE_ID}/command/leave-competition`,
        Buffer.from(
          JSON.stringify(
            buildCommand({
              competitionId: COMPETITION_ID,
              commandId: 'd4444444-4444-4444-a444-444444444444',
            }),
          ),
        ),
      );
      await flushPromises();
      complete();
      await flushPromises();
      expect(membership.snapshot).toEqual({ competitionId: null, revision: 2 });
      expect(rpcHandler.unsubscribe).toHaveBeenCalledOnce();
      expect(retainPublisher.clearCompetitionTopics).toHaveBeenCalledWith(COMPETITION_ID, LANE_ID);
    });

    it('closes all subscriptions on disconnect during a join and ignores later queued joins', async () => {
      const complete = await startJoin();
      const closing = handler.unsubscribe();
      mqttClient.emitMessage(
        `saika/lane/${LANE_ID}/command/join-competition`,
        Buffer.from(
          JSON.stringify(
            buildCommand({
              competitionId: COMPETITION_ID,
              commandId: 'd4444444-4444-4444-a444-444444444444',
            }),
          ),
        ),
      );
      complete();
      await closing;
      await flushPromises();
      expect(handler.competitionId).toBe(COMPETITION_ID);
      expect(broadcastHandler.unsubscribeFromCompetition).toHaveBeenCalledOnce();
      expect(rpcHandler.unsubscribe).toHaveBeenCalledOnce();
      expect(mqttClient.publish).toHaveBeenCalledTimes(2);
    });
  });

  describe('join-competition', () => {
    it('subscribes to competition topics and child handlers', async () => {
      const cmd = buildCommand({ competitionId: COMPETITION_ID });

      await sendMessage('join-competition', cmd);

      expect(mqttClient.subscribe).not.toHaveBeenCalledWith(`saika/competition/${COMPETITION_ID}/#`, 1);
      expect(broadcastHandler.subscribeToCompetition).toHaveBeenCalledWith(COMPETITION_ID);
      expect(perLaneHandler.subscribeToCompetition).toHaveBeenCalledWith(COMPETITION_ID);
      expect(rpcHandler.subscribe).toHaveBeenCalledWith(COMPETITION_ID);
      expect(competitionStateSubscriber.subscribe).toHaveBeenCalledWith(COMPETITION_ID, 'join');
      expect(storage.set).toHaveBeenCalledWith('mqtt.competitionId', COMPETITION_ID);
    });

    it('sets competitionId after joining', async () => {
      expect(handler.competitionId).toBeNull();

      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));

      expect(handler.competitionId).toBe(COMPETITION_ID);
      expect(onChange).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ competitionId: COMPETITION_ID, revision: 1 }),
      );
    });

    it('sends done ACK on success', async () => {
      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement'));

      expect(ackCalls.length).toBe(2);
      const doneAck = JSON.parse(ackCalls[1]![1] as string);
      expect(doneAck.status).toBe('done');
    });
  });

  describe('probe-clock', () => {
    it('returns receive and send timestamps without requiring competition membership', async () => {
      const directorSentAt = '2026-09-01T00:00:00.000Z';
      await sendMessage('probe-clock', buildCommand({ directorSentAt }));

      const acknowledgements = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter((call) => call[0].includes('/acknowledgement'));
      const done = JSON.parse(acknowledgements[1]![1]);
      expect(done).toMatchObject({
        status: 'done',
        data: { directorSentAt },
      });
      expect(Date.parse(done.data.laneReceivedAt)).not.toBeNaN();
      expect(Date.parse(done.data.laneSentAt)).not.toBeNaN();
      expect(handler.competitionId).toBeNull();
    });
  });

  describe('activate-safety-stop', () => {
    it.each(['done', 'error'])(
      'starts STOP before the broker confirms executing and still sends %s second',
      async (outcome) => {
        let confirm!: () => void;
        mqttClient.publish.mockReturnValueOnce(
          new Promise<void>((resolve) => {
            confirm = resolve;
          }),
        );
        if (outcome === 'error')
          vi.mocked(safetyStopControl.activate).mockRejectedValueOnce(new Error('Freeze failed'));
        const command = buildCommand({
          safetyStopId: 'd4444444-4444-4444-a444-444444444444',
          reason: 'Unsafe condition',
        });
        const acknowledgements = () => mqttClient.publish.mock.calls.map(([, body]) => JSON.parse(body).status);

        await sendMessage('activate-safety-stop', command);
        try {
          expect(safetyStopControl.activate).toHaveBeenCalledOnce();
          expect(acknowledgements()).toEqual(['executing']);
        } finally {
          confirm();
          await flushPromises();
        }
        expect(acknowledgements()).toEqual(['executing', outcome]);
      },
    );

    it('keeps clearance waiting for its executing acknowledgement', async () => {
      let confirm!: () => void;
      mqttClient.publish.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          confirm = resolve;
        }),
      );
      await sendMessage(
        'clear-safety-stop',
        buildCommand({
          safetyStopId: 'd4444444-4444-4444-a444-444444444444',
          clearanceReason: 'Confirmed safe',
          confirmedSafe: true,
        }),
      );
      expect(safetyStopControl.clear).not.toHaveBeenCalled();
      confirm();
      await flushPromises();
      expect(safetyStopControl.clear).toHaveBeenCalledOnce();
    });

    function openShootOff() {
      vi.mocked(shootOffControl.getState).mockReturnValue({
        competitionId: COMPETITION_ID,
        runId: 'e5555555-5555-4555-a555-555555555555',
        iteration: 3,
        timerStartAt: '2026-09-02T00:00:00.000Z',
        timerDurationSeconds: 50,
        shotsPerLane: 1,
        status: 'OPEN',
        recordedShotIds: [],
      });
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: 'f6666666-6666-4666-a666-666666666666',
        competitionId: COMPETITION_ID,
        purpose: 'SHOOT_OFF',
        phase: 'ARMED',
      } as ReturnType<ITimedTargetControl['getState']>);
    }

    it('closes an active shoot-off window so clearing STOP cannot resume it', async () => {
      openShootOff();

      await sendMessage(
        'activate-safety-stop',
        buildCommand({
          safetyStopId: 'd4444444-4444-4444-a444-444444444444',
          reason: 'Unsafe condition',
        }),
      );

      expect(safetyStopControl.activate).toHaveBeenCalled();
      expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, 'e5555555-5555-4555-a555-555555555555', 3);
      expect(timedTargetControl.cancel).toHaveBeenCalledExactlyOnceWith({
        sequenceId: 'f6666666-6666-4666-a666-666666666666',
        reason: 'Safety stop d4444444-4444-4444-a444-444444444444: Unsafe condition',
      });
      expect(safetyStatePublisher.publishCurrentState).toHaveBeenCalled();
      const acknowledgements = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter((call) => call[0].includes('/acknowledgement'));
      expect(JSON.parse(acknowledgements[1]![1])).toMatchObject({
        status: 'done',
        data: { status: 'STOPPED', timerRestarted: false },
      });
    });

    it('closes both windows when an unrecorded STOP follows a previous clearance', async () => {
      openShootOff();
      const pending = safetyStopControl.getState()!;
      Object.assign(safetyStopControl, { unrecordedStop: pending });
      vi.mocked(safetyStopControl.getState).mockReturnValue(
        pending.clear({ clearanceReason: 'Earlier clearance', clearedBy: 'Official', clearedAt: new Date() }),
      );
      vi.mocked(safetyStopControl.activate).mockRejectedValueOnce(
        Object.assign(new Error('Stop request unrecorded.'), { code: 'STOP_REQUEST_UNRECORDED' }),
      );

      await sendMessage(
        'activate-safety-stop',
        buildCommand({ safetyStopId: pending.safetyStopId, reason: pending.reason }),
      );

      expect(timedTargetControl.cancel).toHaveBeenCalledOnce();
      expect(shootOffControl.close).toHaveBeenCalledOnce();
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]);
      expect(ack).toMatchObject({ status: 'error', error: { code: 'STOP_REQUEST_UNRECORDED' } });
    });

    it('publishes the latched STOP even if closing the shoot-off fails', async () => {
      openShootOff();
      vi.mocked(shootOffControl.close).mockImplementationOnce(() => {
        throw new Error('Shoot-off storage failed');
      });
      await sendMessage(
        'activate-safety-stop',
        buildCommand({ safetyStopId: 'd4444444-4444-4444-a444-444444444444', reason: 'Unsafe condition' }),
      );
      expect(timedTargetControl.cancel).toHaveBeenCalledOnce();
      expect(safetyStatePublisher.publishCurrentState).toHaveBeenCalledOnce();
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]);
      expect(ack).toMatchObject({ status: 'error', error: { message: 'Shoot-off storage failed' } });
    });

    it('retries closing both windows before allowing a matching clearance', async () => {
      openShootOff();
      const current = safetyStopControl.getState()!;
      vi.mocked(safetyStopControl.clear).mockImplementation(async (_input, beforeClear) => {
        beforeClear?.(current);
        return current.clear({ clearanceReason: 'Inspected', clearedBy: 'Official', clearedAt: new Date() });
      });
      vi.mocked(timedTargetControl.cancel).mockImplementationOnce(() => {
        throw new Error('Timed target journal write failed');
      });
      await sendMessage(
        'clear-safety-stop',
        buildCommand({ safetyStopId: current.safetyStopId, clearanceReason: 'Inspected', confirmedSafe: true }),
      );
      expect(shootOffControl.close).toHaveBeenCalledOnce();
      expect(safetyStatePublisher.publishCurrentState).not.toHaveBeenCalled();
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]);
      expect(ack).toMatchObject({ status: 'error', error: { message: 'Timed target journal write failed' } });
    });

    it('cancels the timed target when the STOP latched but the timer freeze failed', async () => {
      openShootOff();
      vi.mocked(safetyStopControl.activate).mockRejectedValue(new Error('Competition timer changed while pausing'));
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: 'f6666666-6666-4666-a666-666666666666',
        competitionId: COMPETITION_ID,
        purpose: 'MATCH',
        phase: 'FIRING',
      } as ReturnType<ITimedTargetControl['getState']>);

      await sendMessage(
        'activate-safety-stop',
        buildCommand({ safetyStopId: 'd4444444-4444-4444-a444-444444444444', reason: 'Unsafe condition' }),
      );

      expect(timedTargetControl.cancel).toHaveBeenCalledWith({
        sequenceId: 'f6666666-6666-4666-a666-666666666666',
        reason: 'Safety stop d4444444-4444-4444-a444-444444444444: Unsafe condition',
      });
      expect(shootOffControl.close).toHaveBeenCalledOnce();
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]);
      expect(ack).toMatchObject({ status: 'error', error: { message: 'Competition timer changed while pausing' } });
    });

    it('still closes the shoot-off and publishes the STOP when the timed target cannot be cancelled', async () => {
      openShootOff();
      vi.mocked(timedTargetControl.cancel).mockImplementation(() => {
        throw new Error('Timed target journal write failed');
      });

      await sendMessage(
        'activate-safety-stop',
        buildCommand({ safetyStopId: 'd4444444-4444-4444-a444-444444444444', reason: 'Unsafe condition' }),
      );

      expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, 'e5555555-5555-4555-a555-555555555555', 3);
      expect(safetyStatePublisher.publishCurrentState).toHaveBeenCalled();
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]);
      expect(ack).toMatchObject({ status: 'error', error: { message: 'Timed target journal write failed' } });
    });

    it('reports the freeze failure when the timed target cannot be cancelled either', async () => {
      openShootOff();
      vi.mocked(shootOffControl.close).mockImplementationOnce(() => {
        throw new Error('Shoot-off storage failed');
      });
      vi.mocked(safetyStopControl.activate).mockRejectedValue(new Error('Competition timer changed while pausing'));
      vi.mocked(timedTargetControl.getState).mockReturnValue({
        sequenceId: 'f6666666-6666-4666-a666-666666666666',
        competitionId: COMPETITION_ID,
        purpose: 'MATCH',
        phase: 'FIRING',
      } as ReturnType<ITimedTargetControl['getState']>);
      vi.mocked(timedTargetControl.cancel).mockImplementation(() => {
        throw new Error('Timed target journal write failed');
      });

      await sendMessage(
        'activate-safety-stop',
        buildCommand({ safetyStopId: 'd4444444-4444-4444-a444-444444444444', reason: 'Unsafe condition' }),
      );

      expect(shootOffControl.close).toHaveBeenCalledOnce();
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]);
      expect(ack).toMatchObject({ status: 'error', error: { message: 'Competition timer changed while pausing' } });
    });
  });

  describe('redelivery after a failed STOP', () => {
    const stop = { safetyStopId: 'd4444444-4444-4444-a444-444444444444', reason: 'Unsafe condition' };

    function acknowledgementStatuses(): string[] {
      return vi
        .mocked(mqttClient.publish)
        .mock.calls.filter((call) => call[0].includes('/acknowledgement'))
        .map((call) => JSON.parse(call[1]).status);
    }

    it('runs the same STOP again after it could not be recorded', async () => {
      vi.mocked(safetyStopControl.activate).mockRejectedValueOnce(
        Object.assign(new Error('Stop request unrecorded.'), { code: 'STOP_REQUEST_UNRECORDED' }),
      );
      await sendMessage('activate-safety-stop', buildCommand(stop));
      await sendMessage('activate-safety-stop', buildCommand(stop));
      expect(safetyStopControl.activate).toHaveBeenCalledTimes(2);
      expect(acknowledgementStatuses()).toEqual(['executing', 'error', 'executing', 'done']);
      const failed = JSON.parse(
        vi.mocked(mqttClient.publish).mock.calls.filter((call) => call[0].includes('/acknowledgement'))[1]![1],
      );
      expect(failed.error).toEqual({ code: 'STOP_REQUEST_UNRECORDED', message: 'Stop request unrecorded.' });
    });

    it('skips the same STOP after any other failure', async () => {
      vi.mocked(safetyStopControl.activate).mockRejectedValueOnce(
        Object.assign(new Error('Competition timer changed while pausing'), { code: 'OTHER' }),
      );
      await sendMessage('activate-safety-stop', buildCommand(stop));
      await sendMessage('activate-safety-stop', buildCommand(stop));
      expect(safetyStopControl.activate).toHaveBeenCalledOnce();
      expect(acknowledgementStatuses()).toEqual(['executing', 'error']);
    });

    it('skips a clearance that failed with the unrecorded code', async () => {
      vi.mocked(safetyStopControl.clear).mockRejectedValueOnce(
        Object.assign(new Error('Stop request unrecorded.'), { code: 'STOP_REQUEST_UNRECORDED' }),
      );
      const clearance = buildCommand({ ...stop, clearanceReason: 'Confirmed safe', confirmedSafe: true });
      await sendMessage('clear-safety-stop', clearance);
      await sendMessage('clear-safety-stop', clearance);
      expect(safetyStopControl.clear).toHaveBeenCalledOnce();
    });
  });

  describe('ALREADY_IN_COMPETITION error', () => {
    it('acknowledges a retry for the competition it has already joined', async () => {
      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
      (mqttClient.publish as ReturnType<typeof vi.fn>).mockClear();

      const topic = `saika/lane/${LANE_ID}/command/join-competition`;
      const retry = buildCommand({
        commandId: 'd4444444-4444-4444-a444-444444444444',
        competitionId: COMPETITION_ID,
      });
      mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(retry)));
      await flushPromises();

      const acknowledgements = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls.filter((call: unknown[]) =>
        (call[0] as string).includes('/acknowledgement'),
      );
      expect(JSON.parse(acknowledgements[1]![1] as string)).toMatchObject({
        commandId: retry.commandId,
        status: 'done',
      });
      expect(broadcastHandler.subscribeToCompetition).toHaveBeenCalledTimes(1);
    });

    it('returns error ACK when already in competition', async () => {
      // First join
      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));

      (mqttClient.publish as ReturnType<typeof vi.fn>).mockClear();

      // Second join attempt
      const topic = `saika/lane/${LANE_ID}/command/join-competition`;
      const cmd2 = buildCommand({
        commandId: 'd4444444-4444-4444-a444-444444444444',
        competitionId: 'f6666666-6666-4666-a666-666666666666',
      });
      mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(cmd2)));
      await flushPromises();

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement'));

      expect(ackCalls.length).toBe(2);
      const errorAck = JSON.parse(ackCalls[1]![1] as string);
      expect(errorAck.status).toBe('error');
      expect(errorAck.error.code).toBe('MQTT_ALREADY_IN_COMPETITION');
    });
  });

  describe('leave-competition', () => {
    it('unsubscribes from competition topics and child handlers', async () => {
      // Join first
      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
      vi.mocked(shootOffControl.getState).mockReturnValue({
        competitionId: COMPETITION_ID,
        runId: 'e5555555-5555-4555-a555-555555555555',
        iteration: 2,
        timerStartAt: new Date().toISOString(),
        timerDurationSeconds: 50,
        shotsPerLane: 1,
        status: 'COMPLETE',
        recordedShotIds: ['f6666666-6666-4666-a666-666666666666'],
      });

      (mqttClient.publish as ReturnType<typeof vi.fn>).mockClear();

      // Leave
      const topic = `saika/lane/${LANE_ID}/command/leave-competition`;
      const leaveCmd = buildCommand({
        commandId: 'd4444444-4444-4444-a444-444444444444',
        competitionId: COMPETITION_ID,
      });
      mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(leaveCmd)));
      await flushPromises();

      expect(broadcastHandler.unsubscribeFromCompetition).toHaveBeenCalled();
      expect(perLaneHandler.unsubscribeFromCompetition).toHaveBeenCalled();
      expect(rpcHandler.unsubscribe).toHaveBeenCalled();
      expect(competitionStateSubscriber.unsubscribe).toHaveBeenCalled();
      expect(retainPublisher.clearCompetitionTopics).toHaveBeenCalledWith(COMPETITION_ID, LANE_ID);
      expect(shootOffControl.close).toHaveBeenCalledWith(COMPETITION_ID, 'e5555555-5555-4555-a555-555555555555', 2);
      expect(storage.delete).toHaveBeenCalledWith('mqtt.competitionId');
      expect(handler.competitionId).toBeNull();
    });

    it('cancels pending starts before retained cleanup while keeping the safety STOP available', async () => {
      membership.setCompetitionId(COMPETITION_ID);
      let finishCleanup!: () => void;
      vi.mocked(retainPublisher.clearCompetitionTopics).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishCleanup = resolve;
          }),
      );
      await sendMessage('leave-competition', buildCommand({ competitionId: COMPETITION_ID }));
      expect(retainPublisher.clearCompetitionTopics).toHaveBeenCalledOnce();
      expect(handler.competitionId).toBe(COMPETITION_ID);
      // Closing the competition subscriptions cancels starts still waiting for their firing time.
      expect(broadcastHandler.unsubscribeFromCompetition).toHaveBeenCalledOnce();
      expect(perLaneHandler.unsubscribeFromCompetition).toHaveBeenCalledOnce();

      mqttClient.emitMessage(
        `saika/lane/${LANE_ID}/command/activate-safety-stop`,
        Buffer.from(
          JSON.stringify(
            buildCommand({
              commandId: 'f6666666-6666-4666-a666-666666666666',
              safetyStopId: 'd4444444-4444-4444-a444-444444444444',
              reason: 'Unsafe condition',
            }),
          ),
        ),
      );
      await flushPromises();
      expect(safetyStopControl.activate).toHaveBeenCalledOnce();
      expect(handler.competitionId).toBe(COMPETITION_ID);

      finishCleanup();
      await flushPromises();
      expect(handler.competitionId).toBeNull();
    });

    it('sends error ACK when not in competition', async () => {
      await sendMessage('leave-competition', buildCommand({ competitionId: COMPETITION_ID }));

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement'));

      expect(ackCalls.length).toBe(2);
      const errorAck = JSON.parse(ackCalls[1]![1] as string);
      expect(errorAck.status).toBe('error');
      expect(errorAck.error.code).toBe('MQTT_NOT_IN_COMPETITION');
    });
  });

  describe('join rollback', () => {
    it('closes the competition listeners when saving membership fails and allows a fresh join', async () => {
      vi.mocked(storage.set).mockImplementationOnce(() => {
        throw new Error('Cannot save membership');
      });
      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
      expect(membership.snapshot).toEqual({ competitionId: null, revision: 0 });
      expect(onChange).not.toHaveBeenCalled();
      expect(broadcastHandler.unsubscribeFromCompetition).toHaveBeenCalledOnce();
      expect(perLaneHandler.unsubscribeFromCompetition).toHaveBeenCalledOnce();
      expect(rpcHandler.unsubscribe).toHaveBeenCalledOnce();
      expect(competitionStateSubscriber.unsubscribe).toHaveBeenCalledOnce();
      expect(JSON.parse(mqttClient.publish.mock.calls.at(-1)![1])).toMatchObject({
        status: 'error',
        error: { message: 'Cannot save membership' },
      });

      mqttClient.emitMessage(
        `saika/lane/${LANE_ID}/command/join-competition`,
        Buffer.from(
          JSON.stringify(
            buildCommand({
              competitionId: COMPETITION_ID,
              commandId: 'd4444444-4444-4444-a444-444444444444',
            }),
          ),
        ),
      );
      await flushPromises();
      expect(membership.snapshot).toEqual({ competitionId: COMPETITION_ID, revision: 1 });
      expect(onChange).toHaveBeenCalledOnce();
    });

    it('does not enter the competition when a child subscription fails', async () => {
      vi.mocked(perLaneHandler.subscribeToCompetition).mockRejectedValue(new Error('subscribe failed'));

      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));

      expect(handler.competitionId).toBeNull();
      expect(storage.set).not.toHaveBeenCalledWith('mqtt.competitionId', COMPETITION_ID);
      expect(onChange).not.toHaveBeenCalled();
      expect(broadcastHandler.unsubscribeFromCompetition).toHaveBeenCalled();
      const acknowledgements = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter((call) => call[0].includes('/acknowledgement'));
      expect(JSON.parse(acknowledgements[1]![1]).status).toBe('error');
    });
  });

  describe('join after leave', () => {
    it('allows joining after leaving', async () => {
      // Join
      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));

      // Leave
      const leaveTopic = `saika/lane/${LANE_ID}/command/leave-competition`;
      const leaveCmd = buildCommand({
        commandId: 'd4444444-4444-4444-a444-444444444444',
        competitionId: COMPETITION_ID,
      });
      mqttClient.emitMessage(leaveTopic, Buffer.from(JSON.stringify(leaveCmd)));
      await flushPromises();
      expect(handler.competitionId).toBeNull();

      // Join again
      (mqttClient.publish as ReturnType<typeof vi.fn>).mockClear();
      const joinTopic = `saika/lane/${LANE_ID}/command/join-competition`;
      const joinCmd = buildCommand({
        commandId: 'e5555555-5555-4555-a555-555555555555',
        competitionId: COMPETITION_ID,
      });
      mqttClient.emitMessage(joinTopic, Buffer.from(JSON.stringify(joinCmd)));
      await flushPromises();

      expect(handler.competitionId).toBe(COMPETITION_ID);

      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement'));
      const doneAck = JSON.parse(ackCalls[1]![1] as string);
      expect(doneAck.status).toBe('done');
    });
  });

  describe('ACK topic format', () => {
    it('uses correct tier1 ACK topic', async () => {
      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));

      const expectedAckTopic = `saika/lane/${LANE_ID}/command/join-competition/acknowledgement`;
      const publishCalls = (mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls;
      expect(publishCalls[0]![0]).toBe(expectedAckTopic);
    });
  });
  it('does not emit another change for a duplicate join with a new command ID', async () => {
    await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
    mqttClient.emitMessage(
      `saika/lane/${LANE_ID}/command/join-competition`,
      Buffer.from(
        JSON.stringify(
          buildCommand({
            competitionId: COMPETITION_ID,
            commandId: 'd4444444-4444-4444-a444-444444444444',
          }),
        ),
      ),
    );
    await flushPromises();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(membership.snapshot).toEqual({ competitionId: COMPETITION_ID, revision: 1 });
  });

  it('exposes saved membership before connecting and emits when restoration fails', async () => {
    storage.set('mqtt.competitionId', COMPETITION_ID);
    expect(membership.snapshot).toEqual({ competitionId: COMPETITION_ID, revision: 0 });
    vi.mocked(competitionStateSubscriber.subscribe).mockRejectedValueOnce(new Error('restore failed'));
    await handler.subscribe();
    expect(competitionStateSubscriber.subscribe).toHaveBeenCalledWith(COMPETITION_ID, 'restore');
    expect(membership.snapshot).toEqual({ competitionId: null, revision: 1 });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ competitionId: null, revision: 1 }));
  });

  it('retains membership without emitting on disconnect and successful restoration', async () => {
    await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
    onChange.mockClear();
    await handler.unsubscribe();
    expect(membership.snapshot.competitionId).toBe(COMPETITION_ID);
    await handler.subscribe();
    expect(membership.snapshot.competitionId).toBe(COMPETITION_ID);
    expect(onChange).not.toHaveBeenCalled();
  });

  function emitMembership(action: 'leave-competition' | 'join-competition', commandId: string) {
    mqttClient.emitMessage(
      `saika/lane/${LANE_ID}/command/${action}`,
      Buffer.from(JSON.stringify(buildCommand({ competitionId: COMPETITION_ID, commandId }))),
    );
  }

  it('keeps the assignment if storing the leave fails and removes both on retry', async () => {
    await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
    const assigned = await assignments.assign(COMPETITION_ID, { id: 'athlete-4', startNumber: 4, name: 'Athlete' });
    onChange.mockClear();
    vi.mocked(storage.setMany).mockImplementationOnce(() => {
      throw new Error('storage failed');
    });
    emitMembership('leave-competition', 'd4444444-4444-4444-a444-444444444444');
    await flushPromises();
    expect(JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]).status).toBe('error');
    expect(membership.snapshot).toEqual({ competitionId: COMPETITION_ID, revision: 1 });
    expect(assignments.current()).toEqual(assigned);
    expect(onChange).not.toHaveBeenCalled();

    emitMembership('leave-competition', 'f6666666-6666-4666-a666-666666666666');
    await flushPromises();
    expect(JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]).status).toBe('done');
    expect(membership.snapshot).toEqual({ competitionId: null, revision: 2 });
    expect(assignments.current()).toBeNull();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledOnce();
  });

  it.each(['retain', 'unsubscribe'])(
    'keeps membership if leave %s cleanup fails and restores it on rejoin',
    async (step) => {
      await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
      const assigned = await assignments.assign(COMPETITION_ID, null);
      onChange.mockClear();
      if (step === 'retain')
        vi.mocked(retainPublisher.clearCompetitionTopics).mockRejectedValueOnce(new Error('cleanup failed'));
      else vi.mocked(perLaneHandler.unsubscribeFromCompetition).mockRejectedValueOnce(new Error('cleanup failed'));
      emitMembership('leave-competition', 'd4444444-4444-4444-a444-444444444444');
      await flushPromises();
      expect(membership.snapshot).toEqual({ competitionId: COMPETITION_ID, revision: 1 });
      expect(onChange).not.toHaveBeenCalled();
      expect(assignments.current()).toEqual(assigned);
      const acks = vi.mocked(mqttClient.publish).mock.calls.filter((call) => call[0].includes('/acknowledgement'));
      expect(JSON.parse(acks.at(-1)![1]).status).toBe('error');

      const retry = 'f6666666-6666-4666-a666-666666666666';
      emitMembership('join-competition', retry);
      await flushPromises();
      expect(competitionStateSubscriber.subscribe).toHaveBeenLastCalledWith(COMPETITION_ID, 'restore');
      expect(perLaneHandler.subscribeToCompetition).toHaveBeenCalledTimes(2);
      expect(rpcHandler.subscribe).toHaveBeenCalledTimes(2);
      expect(onChange).not.toHaveBeenCalled();
      expect(JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1])).toMatchObject({
        commandId: retry,
        status: 'done',
      });
    },
  );

  it('waits for pending unsubscriptions even if retained cleanup fails immediately', async () => {
    await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
    vi.mocked(retainPublisher.clearCompetitionTopics).mockRejectedValueOnce(new Error('cleanup failed'));
    let finish!: () => void;
    vi.mocked(rpcHandler.unsubscribe).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    vi.mocked(mqttClient.publish).mockClear();
    emitMembership('leave-competition', 'd4444444-4444-4444-a444-444444444444');
    emitMembership('join-competition', 'f6666666-6666-4666-a666-666666666666');
    await flushPromises();
    expect(rpcHandler.unsubscribe).toHaveBeenCalledOnce();
    expect(mqttClient.publish).not.toHaveBeenCalledWith(
      expect.stringContaining('/join-competition/'),
      expect.anything(),
      expect.anything(),
    );
    finish();
    await flushPromises();
    expect(rpcHandler.subscribe).toHaveBeenCalledTimes(2);
  });

  it('emits leave only after retained cleanup, unsubscription and durable removal', async () => {
    await sendMessage('join-competition', buildCommand({ competitionId: COMPETITION_ID }));
    const assigned = await assignments.assign(COMPETITION_ID, null);
    onChange.mockClear();
    let finishCleanup!: () => void;
    vi.mocked(retainPublisher.clearCompetitionTopics).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCleanup = resolve;
        }),
    );
    let finishUnsubscribe!: () => void;
    vi.mocked(perLaneHandler.unsubscribeFromCompetition).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishUnsubscribe = resolve;
        }),
    );
    mqttClient.emitMessage(
      `saika/lane/${LANE_ID}/command/leave-competition`,
      Buffer.from(
        JSON.stringify(
          buildCommand({
            competitionId: COMPETITION_ID,
            commandId: 'd4444444-4444-4444-a444-444444444444',
          }),
        ),
      ),
    );
    await flushPromises();
    expect(membership.snapshot.competitionId).toBe(COMPETITION_ID);
    expect(onChange).not.toHaveBeenCalled();
    finishCleanup();
    await flushPromises();
    expect(membership.snapshot.competitionId).toBe(COMPETITION_ID);
    expect(onChange).not.toHaveBeenCalled();
    let storedAtEvent: unknown;
    expect(assignments.current()).toEqual(assigned);
    onChange.mockImplementation(() => {
      storedAtEvent = [membership.snapshot.competitionId, assignments.current()];
    });
    finishUnsubscribe();
    await flushPromises();
    expect(membership.snapshot).toEqual({ competitionId: null, revision: 2 });
    expect(storedAtEvent).toEqual([null, null]);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ competitionId: null, revision: 2 }));
  });
});
