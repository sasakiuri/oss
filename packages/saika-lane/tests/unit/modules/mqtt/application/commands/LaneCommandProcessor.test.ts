// SPDX-License-Identifier: Apache-2.0
import type { CommandAcknowledgement } from '@sasakiuri/saika-protocol/Acknowledgement';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LaneInterruptionRecord } from '@/main/modules/competition-interruption';
import { CommandIdempotencyGuard } from '@/main/modules/mqtt/application/commands/CommandIdempotencyGuard';
import {
  LaneCommandProcessor,
  type LaneCommandPolicy,
  type LaneCommandTable,
} from '@/main/modules/mqtt/application/commands/LaneCommandProcessor';
import { CommandAuthorizationPolicy } from '@/main/modules/mqtt/domain/CommandAuthorizationPolicy';
import { laneCommandSchemas } from '@/main/modules/mqtt/domain/MqttCommandSchemas';
import type { LaneSafetyStopState } from '@/main/modules/safety-stop';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const commandId = 'c3333333-3333-4333-a333-333333333333';
const now = '2026-09-09T00:00:00.000Z';
const command = { commandId, issuedBy: 'director', issuedAt: now, directorSentAt: now };

const UNGATED = { whileSafetyStopped: 'run', whileInterrupted: 'run', whileTransferPending: 'run' } as const;

function setup(policy = new CommandAuthorizationPolicy(), isReady = () => true) {
  const latches = {
    stopped: false,
    lastStop: null as LaneSafetyStopState | null,
    interruption: null as LaneInterruptionRecord | null,
    transferPending: false,
  };
  const publications: CommandAcknowledgement[] = [];
  const mqtt = {
    connectionScope: Symbol(),
    publish: vi.fn(async (_topic: string, payload: string) => {
      publications.push(JSON.parse(payload));
    }),
  };
  const guard = new CommandIdempotencyGuard();
  const laneIdentity = { laneId: vi.fn(() => 'lane') };
  const processor = new LaneCommandProcessor({
    mqttClient: mqtt,
    idempotencyGuard: guard,
    commandAuthorization: policy,
    laneIdentity,
    isReady,
    latches: {
      safetyStop: {
        isStopped: () => latches.stopped,
        getState: () => (latches.stopped ? ({ safetyStopId: 'stop-1' } as LaneSafetyStopState) : latches.lastStop),
      },
      interruptions: { get: () => latches.interruption },
      reserveTransfer: {
        assertMutationAllowed: () => {
          if (latches.transferPending) throw new Error('Transfer pending');
        },
      },
    },
  });
  const execute = vi.fn().mockResolvedValue(undefined);
  const request = {
    logContext: 'test',
    action: 'probe-clock',
    payload: Buffer.from(JSON.stringify(command)),
    acknowledgementTopic: 'ack',
    commands: {
      'probe-clock': { schema: laneCommandSchemas.ProbeClockCommandSchema, requiresReady: true, ...UNGATED },
    } as LaneCommandTable,
    execute,
  };
  return { processor, mqtt, guard, publications, execute, request, latches, laneIdentity };
}

describe('LaneCommandProcessor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  it('rejects every unready delivery explicitly and permits the same command once READY', async () => {
    let ready = false;
    const { processor, request, guard, publications, execute } = setup(undefined, () => ready);
    await processor.handle(request);
    await processor.handle(request);
    expect(execute).not.toHaveBeenCalled();
    expect(guard.size).toBe(0);
    expect(publications.map((ack) => ack.status)).toEqual(['error', 'error']);
    expect(publications[0]?.error?.message).toContain('not READY');
    ready = true;
    await processor.handle(request);
    expect(execute).toHaveBeenCalledOnce();
    expect(publications.map((ack) => ack.status)).toEqual(['error', 'error', 'executing', 'done']);
  });

  it('preserves receipt time, response data, and both authorization and command warnings', async () => {
    const { processor, mqtt, publications, execute, request } = setup(new CommandAuthorizationPolicy('ADVISORY'));
    mqtt.publish.mockImplementationOnce(async (_topic, payload) => {
      publications.push(JSON.parse(payload));
      vi.setSystemTime(Date.parse(now) + 100);
    });
    execute.mockResolvedValue({ sample: 'clock evidence' });
    await processor.handle({ ...request, prepare: () => ({ warning: 'clock_drift_detected' }) });
    expect(execute).toHaveBeenCalledWith('probe-clock', command, new Date(now), expect.any(Function));
    expect(publications.map((ack) => ack.status)).toEqual(['executing', 'done']);
    expect(publications[1]).toMatchObject({ commandId, laneId: 'lane', data: { sample: 'clock evidence' } });
    expect(publications[1]?.warning).toContain('command_issuer_unverified');
    expect(publications[1]?.warning).toContain('; clock_drift_detected');
    expect(mqtt.publish).toHaveBeenLastCalledWith('ack', expect.any(String), { qos: 1, retain: false });
  });

  it('ignores malformed JSON without executing or acknowledging it', async () => {
    const { processor, publications, execute, request } = setup();
    await processor.handle({ ...request, payload: Buffer.from('{invalid') });
    expect(execute).not.toHaveBeenCalled();
    expect(publications).toEqual([]);
  });

  it('ignores malformed JSON of an unknown action without acknowledging it', async () => {
    const { processor, publications, execute, request } = setup();
    await processor.handle({ ...request, action: 'unknown', payload: Buffer.from('{invalid') });
    expect(execute).not.toHaveBeenCalled();
    expect(publications).toEqual([]);
  });

  it.each([null, true, 5, 'text', [], { commandId: 42 }])(
    'rejects invalid payload %j without throwing',
    async (payload) => {
      const { processor, publications, execute, request } = setup();
      await processor.handle({ ...request, payload: Buffer.from(JSON.stringify(payload)) });
      expect(execute).not.toHaveBeenCalled();
      expect(publications).toEqual([
        expect.objectContaining({
          commandId: '',
          status: 'error',
          error: {
            code: 'MQTT_COMMAND_VALIDATION_FAILED',
            message: expect.any(String),
          },
        }),
      ]);
    },
  );

  it.each(['unknown', 'constructor', 'toString', '__proto__'])('rejects unregistered action %s', async (action) => {
    const { processor, publications, execute, request } = setup();
    await processor.handle({ ...request, action });
    expect(execute).not.toHaveBeenCalled();
    expect(publications[0]?.error?.code).toBe('MQTT_UNKNOWN_COMMAND_ACTION');
  });

  it('rejects an unauthorized issuer before consuming the command id', async () => {
    const { processor, publications, execute, request, guard } = setup(
      new CommandAuthorizationPolicy('REQUIRED', ['trusted']),
    );
    await processor.handle(request);
    expect(guard.size).toBe(0);
    expect(execute).not.toHaveBeenCalled();
    expect(publications[0]?.error?.code).toBe('MQTT_COMMAND_UNAUTHORIZED');
    await processor.handle({ ...request, payload: Buffer.from(JSON.stringify({ ...command, issuerId: 'trusted' })) });
    expect(execute).toHaveBeenCalledOnce();
  });

  it('deduplicates a delivery while the first execution is still pending', async () => {
    const { processor, publications, execute, request } = setup();
    let release!: () => void;
    execute.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const first = processor.handle(request);
    await vi.advanceTimersByTimeAsync(0);
    await processor.handle(request);
    expect(execute).toHaveBeenCalledOnce();
    expect(publications.map((ack) => ack.status)).toEqual(['executing']);
    release();
    await first;
    expect(publications.map((ack) => ack.status)).toEqual(['executing', 'done']);
  });

  it('skips untargeted commands without acknowledging them', async () => {
    const { processor, publications, execute, request } = setup();
    await processor.handle({ ...request, prepare: () => ({ skip: true }) });
    expect(execute).not.toHaveBeenCalled();
    expect(publications).toEqual([]);
  });

  it('returns a preparation failure before the executing acknowledgement', async () => {
    const { processor, publications, execute, request } = setup();
    await processor.handle({
      ...request,
      prepare: () => {
        throw ErrorCatalog.createError('MQTT_CLOCK_OUT_OF_SYNC', { driftMs: 31_000 });
      },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(publications.map((ack) => ack.status)).toEqual(['error']);
    expect(publications[0]?.error).toEqual({ code: 'MQTT_CLOCK_OUT_OF_SYNC', message: expect.any(String) });
  });

  it.each([new Error('execution failed'), null, 'execution failed'])(
    'contains execution failure %j',
    async (failure) => {
      const { processor, publications, execute, request } = setup();
      execute.mockRejectedValue(failure);
      await processor.handle(request);
      expect(publications.map((ack) => ack.status)).toEqual(['executing', 'error']);
      expect(publications[1]?.error?.code).toBe('MQTT_COMMAND_EXECUTION_FAILED');
    },
  );

  it('acknowledges a competition phase failure with its detail', async () => {
    const { processor, publications, execute, request } = setup();
    execute.mockRejectedValue(
      ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: 'reset-session is only allowed before competition start; current phase is ACTIVE',
      }),
    );
    await processor.handle(request);
    expect(publications[1]?.error).toEqual({
      code: 'INVALID_PHASE_TRANSITION',
      message:
        'Invalid phase transition: reset-session is only allowed before competition start; current phase is ACTIVE',
    });
  });

  it('continues execution when acknowledgement publication fails', async () => {
    const { processor, mqtt, execute, request } = setup();
    mqtt.publish.mockRejectedValue(new Error('broker unavailable'));
    await expect(processor.handle(request)).resolves.toBeUndefined();
    expect(execute).toHaveBeenCalledOnce();
    expect(mqtt.publish).toHaveBeenCalledTimes(2);
  });

  it.each(['client', 'lane'])(
    'drops a pending command when the receiving %s changes during the executing ACK',
    async (changed) => {
      const { processor, request, publications, execute, mqtt, laneIdentity } = setup();
      const pending = processor.handle(request);
      if (changed === 'client') mqtt.connectionScope = Symbol();
      else laneIdentity.laneId.mockReturnValue('replacement');
      await pending;
      expect(execute).not.toHaveBeenCalled();
      expect(publications).toMatchObject([{ laneId: 'lane', status: 'executing' }]);
    },
  );

  it.each(['done', 'error'])('does not forward a %s ACK to a new broker', async (status) => {
    const { processor, request, publications, execute, mqtt } = setup();
    execute.mockImplementationOnce(async () => {
      mqtt.connectionScope = Symbol();
      if (status === 'error') throw new Error('Execution failed');
      return { sample: 'private clock evidence' };
    });
    await processor.handle(request);
    expect(execute).toHaveBeenCalledOnce();
    expect(publications).toMatchObject([{ status: 'executing' }]);
  });

  describe('command policies', () => {
    function gated(policy: Partial<LaneCommandPolicy>) {
      const context = setup();
      const request = {
        ...context.request,
        competitionId: 'competition-1',
        commands: {
          'probe-clock': {
            schema: laneCommandSchemas.ProbeClockCommandSchema,
            requiresReady: false,
            ...UNGATED,
            ...policy,
          },
        } as LaneCommandTable,
      };
      return { ...context, request };
    }
    const paused = { interruptionId: 'interruption-1', status: 'PAUSED' } as LaneInterruptionRecord;

    it('does not authorize an interrupted stage across a broker change', async () => {
      const { processor, request, latches, execute, mqtt, publications } = gated({ whileInterrupted: 'block' });
      latches.interruption = paused;
      await processor.handle({
        ...request,
        continuesInterruption: async () => {
          mqtt.connectionScope = Symbol();
          return true;
        },
      });
      expect(execute).not.toHaveBeenCalled();
      expect(publications).toMatchObject([{ status: 'executing' }]);
    });

    it('still applies an immediate STOP when the receiving client is replaced', async () => {
      const { processor, request, mqtt, execute, publications } = gated({ executeWhileAcknowledging: true });
      const pending = processor.handle(request);
      mqtt.connectionScope = Symbol();
      await pending;
      expect(execute).toHaveBeenCalledOnce();
      expect(publications).toMatchObject([{ status: 'executing' }]);
    });

    it.each([true, false])(
      'refuses a start after STOP clears during the executing ACK (stopped at receipt: %s)',
      async (stopped) => {
        const { processor, request, latches, publications, mqtt, execute } = gated({ whileSafetyStopped: 'block' });
        latches.stopped = stopped;
        mqtt.publish.mockImplementationOnce(async (_topic, payload) => {
          publications.push(JSON.parse(payload));
          latches.stopped = false;
          latches.lastStop = { safetyStopId: 'stop-1', status: 'CLEAR', clearedAt: new Date() } as LaneSafetyStopState;
        });
        await processor.handle(request);
        expect(execute).not.toHaveBeenCalled();
        expect(publications).toMatchObject([
          { status: 'executing' },
          { status: 'error', error: { code: 'LANE_TIMER_RUN_BLOCKED' } },
        ]);
      },
    );

    it('permits a fresh start after clearance but invalidates it on another clearance of the same STOP ID', async () => {
      const { processor, request, latches, execute } = gated({ whileSafetyStopped: 'block' });
      latches.lastStop = { safetyStopId: 'stop-1', status: 'CLEAR', clearedAt: new Date() } as LaneSafetyStopState;
      await processor.handle(request);
      expect(execute).toHaveBeenCalledOnce();
      const check = execute.mock.calls[0]![3] as () => void;
      expect(() => check()).not.toThrow();
      latches.lastStop = {
        safetyStopId: 'stop-1',
        status: 'CLEAR',
        clearedAt: new Date(Date.now() + 1),
      } as LaneSafetyStopState;
      expect(() => check()).toThrow('Safety stop');
    });

    it('acknowledges an ignored action without effect during a safety stop, before any other latch', async () => {
      const { processor, request, publications, execute, latches } = gated({
        whileSafetyStopped: 'ignore',
        whileInterrupted: 'block',
        whileTransferPending: 'block',
      });
      Object.assign(latches, { stopped: true, transferPending: true, interruption: paused });
      await processor.handle(request);
      expect(execute).not.toHaveBeenCalled();
      expect(publications.map((ack) => ack.status)).toEqual(['executing', 'done']);
    });

    it('refuses a pending transfer before a safety stop and a safety stop before an interruption', async () => {
      const { processor, request, publications, execute, latches } = gated({
        whileSafetyStopped: 'block',
        whileInterrupted: 'block',
        whileTransferPending: 'block',
      });
      Object.assign(latches, { stopped: true, transferPending: true, interruption: paused });
      await processor.handle(request);
      latches.transferPending = false;
      await processor.handle({
        ...request,
        payload: Buffer.from(JSON.stringify({ ...command, commandId: 'c4444444-4444-4444-a444-444444444444' })),
      });
      latches.stopped = false;
      await processor.handle({
        ...request,
        payload: Buffer.from(JSON.stringify({ ...command, commandId: 'c5555555-5555-4555-a555-555555555555' })),
      });
      expect(execute).not.toHaveBeenCalled();
      expect(publications.filter((ack) => ack.status === 'error').map((ack) => ack.error)).toEqual([
        { code: 'MQTT_COMMAND_EXECUTION_FAILED', message: 'Transfer pending' },
        { code: 'MQTT_COMMAND_EXECUTION_FAILED', message: 'Safety stop stop-1 is active; probe-clock is blocked' },
        {
          code: 'MQTT_LANE_INTERRUPTED',
          message: 'Cannot apply probe-clock while Lane interruption interruption-1 is active',
        },
      ]);
    });

    it('runs an action whose policy lets the latch run', async () => {
      const { processor, request, execute, latches } = gated({});
      Object.assign(latches, { stopped: true, transferPending: true, interruption: paused });
      await processor.handle(request);
      expect(execute).toHaveBeenCalledOnce();
    });

    it('ignores an action during an interruption, or lets the handler continue the interrupted stage', async () => {
      const ignored = gated({ whileInterrupted: 'ignore' });
      ignored.latches.interruption = paused;
      await ignored.processor.handle(ignored.request);
      expect(ignored.execute).not.toHaveBeenCalled();
      expect(ignored.publications.map((ack) => ack.status)).toEqual(['executing', 'done']);

      const continued = gated({ whileInterrupted: 'block' });
      continued.latches.interruption = paused;
      const continuesInterruption = vi.fn().mockResolvedValue(true);
      await continued.processor.handle({ ...continued.request, continuesInterruption });
      expect(continuesInterruption).toHaveBeenCalledWith(['probe-clock', command], paused);
      expect(continued.execute).toHaveBeenCalledOnce();
    });

    it.each([
      { interruptionId: 'interruption-2', status: 'RUNNING_MATCH' },
      { interruptionId: 'interruption-1', status: 'PAUSED' },
    ])('does not reuse approval to continue a stage after a change to $interruptionId $status', async (next) => {
      const { processor, request, latches, execute, publications } = gated({ whileInterrupted: 'block' });
      latches.interruption = { interruptionId: 'interruption-1', status: 'RUNNING_MATCH' } as LaneInterruptionRecord;
      await processor.handle({
        ...request,
        continuesInterruption: async () => {
          latches.interruption = next as LaneInterruptionRecord;
          return true;
        },
      });
      expect(execute).not.toHaveBeenCalled();
      expect(publications.at(-1)).toMatchObject({ status: 'error', error: { code: 'MQTT_LANE_INTERRUPTED' } });
    });

    it('refuses an interruption policy for a command that names no competition', async () => {
      const { processor, request, publications, execute } = gated({ whileInterrupted: 'block' });
      await processor.handle({ ...request, competitionId: undefined });
      expect(execute).not.toHaveBeenCalled();
      expect(publications.at(-1)?.error?.message).toBe('probe-clock names no competition to check interruption');
    });

    it('runs a command ID again only after one of its retry codes', async () => {
      const { processor, request, execute } = gated({ retryAfterErrorCodes: ['RETRYABLE'] });
      execute.mockRejectedValueOnce(Object.assign(new Error('retry me'), { code: 'RETRYABLE' }));
      await processor.handle(request);
      await processor.handle(request);
      execute.mockRejectedValueOnce(Object.assign(new Error('final'), { code: 'OTHER' }));
      await processor.handle({
        ...request,
        payload: Buffer.from(JSON.stringify({ ...command, commandId: 'c6666666-6666-4666-a666-666666666666' })),
      });
      await processor.handle({
        ...request,
        payload: Buffer.from(JSON.stringify({ ...command, commandId: 'c6666666-6666-4666-a666-666666666666' })),
      });
      expect(execute).toHaveBeenCalledTimes(3);
    });
  });
});
