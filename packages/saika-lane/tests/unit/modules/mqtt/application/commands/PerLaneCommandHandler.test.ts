// SPDX-License-Identifier: Apache-2.0
import type { MalfunctionFiringRequestPayload } from '@sasakiuri/saika-protocol/MalfunctionFiring';
import { type Mock, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { FinishCompetitionToken } from '@/main/modules/competition';
import { AR60_FINAL } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { LaneTimerService } from '@/main/modules/competition/infra/LaneTimerService';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import { CompetitionInterruptionService } from '@/main/modules/competition-interruption/application/CompetitionInterruptionService';
import { LocalCompetitionInterruptionRepository } from '@/main/modules/competition-interruption/infra/LocalCompetitionInterruptionRepository';
import { LaneAssignments } from '@/main/modules/lane-assignment';
import { StoredLaneAssignment } from '@/main/modules/lane-assignment/infra/StoredLaneAssignment';
import type { IMalfunctionFiringControl, MalfunctionFiringRun } from '@/main/modules/malfunction-firing';
import { CommandIdempotencyGuard } from '@/main/modules/mqtt/application/commands/CommandIdempotencyGuard';
import { LaneCommandProcessor } from '@/main/modules/mqtt/application/commands/LaneCommandProcessor';
import { PerLaneCommandHandler } from '@/main/modules/mqtt/application/commands/PerLaneCommandHandler';
import type { LaneCompetitionStatePublisher } from '@/main/modules/mqtt/application/LaneCompetitionStatePublisher';
import type { LaneScorePublisher } from '@/main/modules/mqtt/application/LaneScorePublisher';
import { CommandAuthorizationPolicy } from '@/main/modules/mqtt/domain/CommandAuthorizationPolicy';
import type {
  IQualificationRecoveryAdjudicationControl,
  IQualificationRecoveryControl,
  IQualificationRecoverySettlementControl,
} from '@/main/modules/qualification-recovery';
import type { IReserveLaneTransferControl } from '@/main/modules/reserve-lane-transfer/domain/ReserveLaneTransfer';
import type { ILaneSafetyStopControl } from '@/main/modules/safety-stop';

import { buildCompetitionState, buildSession } from '../../../../../helpers/factories';
import { flushPromises } from '../../../../../helpers/flushPromises';
import {
  createMockCompetitionRepository,
  createMockCommandBus,
  createMockEventBus,
  createMockMqttClient,
  createMockSessionRepository,
  createMockStorage,
  createMockTimerService,
} from '../../../../../helpers/mockDependencies';

const LANE_ID = 'a1111111-1111-4111-a111-111111111111';
const COMPETITION_ID = 'b2222222-2222-4222-a222-222222222222';
const SESSION_ID = 'd4444444-4444-4444-a444-444444444444';
const INTERRUPTION_ID = 'e5555555-5555-4555-a555-555555555555';
const RECOVERY_RUN_ID = 'f6666666-6666-4666-a666-666666666666';
const RECOVERY_DECISION_ID = 'a7777777-7777-4777-a777-777777777777';

function createMockCompetitionRepo(): ICompetitionRepository {
  return {
    ...createMockCompetitionRepository(),
    save: vi.fn().mockResolvedValue(undefined),
    findById: vi.fn().mockResolvedValue({ sessionId: SESSION_ID, phase: 'IDLE' }),
    delete: vi.fn().mockResolvedValue(undefined),
  };
}

function buildCommand(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    commandId: 'c3333333-3333-4333-a333-333333333333',
    issuedBy: 'director',
    issuedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('PerLaneCommandHandler', () => {
  let mqttClient: ReturnType<typeof createMockMqttClient>;
  let commandBus: ReturnType<typeof createMockCommandBus>;
  let guard: CommandIdempotencyGuard;
  let competitionRepo: ICompetitionRepository;
  let laneAssignments: LaneAssignments;
  let scorePublisher: LaneScorePublisher;
  let competitionStatePublisher: LaneCompetitionStatePublisher;
  let interruptionControl: ICompetitionInterruptionControl;
  let qualificationRecoveryControl: IQualificationRecoveryControl;
  let qualificationRecoveryAdjudicationControl: IQualificationRecoveryAdjudicationControl;
  let qualificationRecoverySettlementControl: IQualificationRecoverySettlementControl;
  let qualificationRecoveryStatePublisher: { publishCurrentState: Mock };
  let malfunctionFiringControl: IMalfunctionFiringControl;
  let reserveTransferControl: IReserveLaneTransferControl;
  let replayTransferredSession: Mock<(competitionId: string) => Promise<void>>;
  let safetyStopped: boolean;
  let lastStop: ReturnType<ILaneSafetyStopControl['getState']>;
  let startupReady: boolean;
  let handler: PerLaneCommandHandler;

  beforeEach(() => {
    startupReady = true;
    mqttClient = createMockMqttClient();
    commandBus = createMockCommandBus();
    guard = new CommandIdempotencyGuard();
    competitionRepo = createMockCompetitionRepo();
    laneAssignments = {
      assign: vi.fn().mockResolvedValue(undefined),
    } as unknown as LaneAssignments;
    scorePublisher = {
      publishCurrentScore: vi.fn().mockResolvedValue(undefined),
    } as unknown as LaneScorePublisher;
    competitionStatePublisher = {
      publishCurrentState: vi.fn().mockResolvedValue(undefined),
    } as unknown as LaneCompetitionStatePublisher;
    interruptionControl = {
      pause: vi.fn().mockResolvedValue({
        interruptionId: 'e5555555-5555-4555-a555-555555555555',
        status: 'PAUSED',
        capturedAt: new Date('2026-08-31T01:00:01.000Z'),
        capturedRemainingSeconds: 240,
        capturedTotalSeconds: 600,
      }),
      resume: vi.fn().mockResolvedValue({
        interruptionId: 'e5555555-5555-4555-a555-555555555555',
        status: 'SIGHTING',
      }),
      resumeMatch: vi.fn().mockResolvedValue({
        interruptionId: 'e5555555-5555-4555-a555-555555555555',
        status: 'RUNNING_MATCH',
      }),
      get: vi.fn().mockReturnValue(null),
      clear: vi.fn(),
    } as unknown as ICompetitionInterruptionControl;
    qualificationRecoveryControl = {
      start: vi.fn().mockResolvedValue({
        runId: RECOVERY_RUN_ID,
        sequenceId: RECOVERY_RUN_ID,
        status: 'RUNNING',
        shots: [],
      }),
      cancel: vi.fn().mockReturnValue({
        runId: RECOVERY_RUN_ID,
        sequenceId: RECOVERY_RUN_ID,
        status: 'CANCELLED',
      }),
      get: vi.fn().mockReturnValue({ runId: RECOVERY_RUN_ID, competitionId: COMPETITION_ID }),
      getLatest: vi.fn().mockReturnValue(null),
      restoreActive: vi.fn().mockReturnValue(null),
    } as unknown as IQualificationRecoveryControl;
    qualificationRecoveryStatePublisher = { publishCurrentState: vi.fn().mockResolvedValue(undefined) };
    qualificationRecoveryAdjudicationControl = {
      get: vi.fn().mockReturnValue(null),
      apply: vi.fn().mockResolvedValue({
        id: 'adjudication-1',
        runId: RECOVERY_RUN_ID,
        competitionId: COMPETITION_ID,
        treatment: 'COMPLETE_REMAINING_SHOTS',
        authorizedShots: 2,
        shots: [{ disposition: 'CREDITED_RECOVERY' }, { disposition: 'CREDITED_MISS' }],
      }),
    } as unknown as IQualificationRecoveryAdjudicationControl;
    qualificationRecoverySettlementControl = {
      get: vi.fn().mockReturnValue(null),
      apply: vi.fn().mockResolvedValue({
        id: 'settlement-1',
        decisionId: RECOVERY_DECISION_ID,
        competitionId: COMPETITION_ID,
        treatment: 'KEEP_RECORDED_SERIES',
        recordedShots: [
          { shotId: 'shot-1' },
          { shotId: 'shot-2' },
          { shotId: 'shot-3' },
          { shotId: 'shot-4' },
          { shotId: 'shot-5' },
        ],
      }),
    } as unknown as IQualificationRecoverySettlementControl;
    safetyStopped = false;
    lastStop = null;
    malfunctionFiringControl = {
      start: vi.fn().mockImplementation(async (request) => firingEvidence(request)),
      read: vi.fn().mockImplementation(() => firingEvidence(firingRequest())),
      cancel: vi.fn().mockImplementation(() => ({ ...firingEvidence(firingRequest()), status: 'CANCELLED' })),
    };
    reserveTransferControl = {
      assertMutationAllowed: vi.fn(),
      execute: vi.fn(),
    } as unknown as IReserveLaneTransferControl;
    replayTransferredSession = vi.fn().mockResolvedValue(undefined);
    handler = new PerLaneCommandHandler({
      mqttClient,
      processor: new LaneCommandProcessor({
        mqttClient,
        idempotencyGuard: guard,
        commandAuthorization: new CommandAuthorizationPolicy(),
        laneIdentity: { laneId: () => LANE_ID },
        isReady: () => startupReady,
        latches: {
          safetyStop: { isStopped: () => safetyStopped, getState: () => lastStop },
          interruptions: interruptionControl,
          reserveTransfer: reserveTransferControl,
        },
      }),
      commandBus,
      competitionRepository: competitionRepo,
      laneAssignments,
      scorePublisher,
      competitionStatePublisher,
      interruptionControl,
      laneIdentity: { laneId: () => LANE_ID },
      qualificationRecoveryControl,
      qualificationRecoveryStatePublisher,
      qualificationRecoveryAdjudicationControl,
      qualificationRecoverySettlementControl,
      malfunctionFiringControl,
      reserveTransferControl,
      replayTransferredSession,
    });

    (commandBus.execute as Mock).mockResolvedValue(undefined);
  });

  async function sendMessage(action: string, payload: Record<string, unknown>): Promise<void> {
    await handler.subscribeToCompetition(COMPETITION_ID);
    const topic = `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/${action}`;
    mqttClient.emitMessage(topic, Buffer.from(JSON.stringify(payload)));
    await flushPromises();
  }

  it('subscribes to per-lane command topic', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);

    expect(mqttClient.subscribe).toHaveBeenCalledWith(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/+`,
      1,
    );
  });

  it('unsubscribes from per-lane command topic', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);
    await handler.unsubscribeFromCompetition();

    expect(mqttClient.unsubscribe).toHaveBeenCalledWith(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/+`,
    );
  });

  it('does not open a subscription superseded by a leave while closing the previous topic', async () => {
    const opening = handler.subscribeToCompetition(COMPETITION_ID);
    await handler.unsubscribeFromCompetition();
    await opening;
    expect(mqttClient.subscribe).not.toHaveBeenCalled();
    expect(mqttClient.onMessage).not.toHaveBeenCalled();
  });

  it('subscribes before it registers the command listener', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);
    const [subscribedAt] = vi.mocked(mqttClient.subscribe).mock.invocationCallOrder;
    const [listenedAt] = vi.mocked(mqttClient.onMessage).mock.invocationCallOrder;
    expect(subscribedAt).toBeLessThan(listenedAt!);
  });

  it.each(['assign-athlete', 'reset-session', 'pause-timer', 'resume-timer', 'resume-match'])(
    'rejects %s with an error ACK without changing the run while startup is ERROR',
    async (action) => {
      startupReady = false;
      await sendMessage(
        action,
        buildCommand({
          athlete: null,
          interruptionId: INTERRUPTION_ID,
          pausedAt: new Date().toISOString(),
          timerStartAt: new Date().toISOString(),
          authorizedRemainingSeconds: 100,
          unlimitedSightingShots: false,
        }),
      );
      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(competitionRepo.findById).not.toHaveBeenCalled();
      expect(laneAssignments.assign).not.toHaveBeenCalled();
      expect(interruptionControl.pause).not.toHaveBeenCalled();
      expect(interruptionControl.resume).not.toHaveBeenCalled();
      expect(interruptionControl.resumeMatch).not.toHaveBeenCalled();
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]);
      expect(ack).toMatchObject({ status: 'error', error: { message: expect.stringContaining('not READY') } });
      expect(vi.mocked(mqttClient.publish).mock.calls).toHaveLength(1);
    },
  );

  describe('assign-athlete', () => {
    it.each(['rejoin', 'transfer'])('rechecks the assignment after a %s during the session read', async (change) => {
      const storage = createMockStorage();
      const assignments = new LaneAssignments(new StoredLaneAssignment(storage), async () => {
        if (change === 'rejoin') {
          await handler.unsubscribeFromCompetition();
          await handler.subscribeToCompetition(COMPETITION_ID);
        } else {
          vi.mocked(reserveTransferControl.assertMutationAllowed).mockImplementation(() => {
            throw new Error('Transfer pending');
          });
        }
        return { id: SESSION_ID, startedAt: new Date(), empty: true };
      });
      const publish = vi.fn().mockResolvedValue(undefined);
      assignments.publishWith({ publish });
      vi.mocked(laneAssignments.assign).mockImplementationOnce(assignments.assign.bind(assignments));
      await sendMessage(
        'assign-athlete',
        buildCommand({
          athlete: { startNumber: 1, id: 'athlete-1', name: 'Initial entrant' },
        }),
      );
      expect(assignments.current(COMPETITION_ID)).toBeNull();
      expect(assignments.registeredSessionAssignment(COMPETITION_ID, SESSION_ID)).toBeUndefined();
      expect(publish).not.toHaveBeenCalled();
      expect(JSON.parse(mqttClient.publish.mock.calls.at(-1)![1])).toMatchObject({
        status: 'error',
        error: change === 'rejoin' ? { code: 'MQTT_NOT_IN_COMPETITION' } : { message: 'Transfer pending' },
      });
    });

    it('executes AssignAthlete command', async () => {
      const cmd = buildCommand({
        athlete: { startNumber: 1, id: 'athlete-1', name: 'Test Athlete' },
      });

      await sendMessage('assign-athlete', cmd);

      expect(laneAssignments.assign).toHaveBeenCalledWith(
        COMPETITION_ID,
        expect.objectContaining({ id: 'athlete-1', name: 'Test Athlete' }),
        expect.any(Function),
      );
    });

    it('executes AssignAthlete with null athlete (unassign)', async () => {
      const cmd = buildCommand({ athlete: null });

      await sendMessage('assign-athlete', cmd);

      expect(laneAssignments.assign).toHaveBeenCalledWith(COMPETITION_ID, null, expect.any(Function));
    });
  });

  describe('reset-session', () => {
    it('executes ResetSession command with correct sessionId from competition', async () => {
      const cmd = buildCommand({ reason: 'Device malfunction' });

      await sendMessage('reset-session', cmd);

      expect(competitionRepo.findById).toHaveBeenCalledWith(COMPETITION_ID);
      expect(commandBus.execute).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ sessionId: SESSION_ID }),
      );
      expect(scorePublisher.publishCurrentScore).toHaveBeenCalledOnce();
      expect(vi.mocked(commandBus.execute).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(scorePublisher.publishCurrentScore).mock.invocationCallOrder[0]!,
      );
    });

    it('sends an error ACK when the reset score cannot be retained', async () => {
      vi.mocked(scorePublisher.publishCurrentScore).mockRejectedValue(new Error('broker unavailable'));

      await sendMessage('reset-session', buildCommand({ reason: 'Device malfunction' }));

      const ackCalls = vi
        .mocked(mqttClient.publish)
        .mock.calls.filter((call) => (call[0] as string).includes('/acknowledgement'));
      const errorAck = JSON.parse(ackCalls.at(-1)![1] as string);
      expect(errorAck.status).toBe('error');
      expect(errorAck.error.code).toBe('MQTT_COMMAND_EXECUTION_FAILED');
    });

    it('sends error ACK when competition not found', async () => {
      vi.mocked(competitionRepo.findById).mockResolvedValue(null);
      const cmd = buildCommand({ reason: 'Device malfunction' });

      await sendMessage('reset-session', cmd);

      const publishCalls = (mqttClient.publish as Mock).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement'));

      // executing ACK + error ACK
      expect(ackCalls.length).toBe(2);
      const errorAck = JSON.parse(ackCalls[1]![1] as string);
      expect(errorAck.status).toBe('error');
      expect(errorAck.error).toEqual({
        code: 'COMPETITION_NOT_FOUND',
        message: `Competition state not found: ${COMPETITION_ID}`,
      });
    });

    it('rejects reset after the competition has started', async () => {
      vi.mocked(competitionRepo.findById).mockResolvedValue({
        sessionId: SESSION_ID,
        phase: 'ACTIVE',
      } as Awaited<ReturnType<ICompetitionRepository['findById']>>);

      await sendMessage('reset-session', buildCommand({ reason: 'Device malfunction' }));

      expect(commandBus.execute).not.toHaveBeenCalled();
      const publishCalls = (mqttClient.publish as Mock).mock.calls;
      const errorAck = JSON.parse(publishCalls.at(-1)![1] as string);
      expect(errorAck.status).toBe('error');
      expect(errorAck.error.code).toBe('INVALID_PHASE_TRANSITION');
    });
  });

  describe('Lane interruption commands', () => {
    it('pauses only this Lane and returns the captured timer in the done ACK', async () => {
      await sendMessage(
        'pause-timer',
        buildCommand({ interruptionId: INTERRUPTION_ID, pausedAt: '2026-08-31T01:00:00.000Z' }),
      );

      expect(interruptionControl.pause).toHaveBeenCalledWith({
        competitionId: COMPETITION_ID,
        interruptionId: INTERRUPTION_ID,
        pausedAt: new Date('2026-08-31T01:00:00.000Z'),
      });
      expect(competitionStatePublisher.publishCurrentState).toHaveBeenCalledWith(COMPETITION_ID);
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({
        status: 'done',
        data: { interruptionId: INTERRUPTION_ID, remainingSeconds: 240, totalSeconds: 600 },
      });
    });

    it('applies the authorized timer and a later MATCH transition independently', async () => {
      await sendMessage(
        'resume-timer',
        buildCommand({
          interruptionId: INTERRUPTION_ID,
          timerStartAt: '2026-08-31T01:10:00.000Z',
          authorizedRemainingSeconds: 540,
          unlimitedSightingShots: true,
        }),
      );
      expect(interruptionControl.resume).toHaveBeenCalledWith(
        {
          competitionId: COMPETITION_ID,
          interruptionId: INTERRUPTION_ID,
          timerStartAt: new Date('2026-08-31T01:10:00.000Z'),
          authorizedRemainingSeconds: 540,
          unlimitedSightingShots: true,
        },
        expect.any(Function),
      );

      guard.clear();
      await sendMessage('resume-match', buildCommand({ interruptionId: INTERRUPTION_ID }));
      expect(interruptionControl.resumeMatch).toHaveBeenCalledWith(
        { competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID },
        expect.any(Function),
      );
    });
  });

  describe('Qualification recovery commands', () => {
    function startCommand() {
      return buildCommand({
        runId: RECOVERY_RUN_ID,
        decisionId: RECOVERY_DECISION_ID,
        interruptionId: INTERRUPTION_ID,
        stageIndex: 1,
        seriesIndex: 0,
        expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
        expectedSeriesShotLimit: 5,
        expectedRecordedShots: 3,
        authorization: {
          phase: 'SERIES_RECOVERY',
          seriesRecovery: {
            treatment: 'COMPLETE_REMAINING_SHOTS',
            shotsToFire: 2,
            execution: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 48, totalSeconds: 96 },
          },
        },
        loadAt: '2026-09-03T01:00:00.000Z',
        officialName: 'Jury Member',
        decisionRuleReference: '8.8.1(c-d)',
        decidedAt: '2026-09-03T00:59:00.000Z',
      });
    }

    function cancelCommand() {
      return buildCommand({ runId: RECOVERY_RUN_ID, reason: 'Jury cancelled the recovery' });
    }

    function applyCommand() {
      return buildCommand({
        runId: RECOVERY_RUN_ID,
        appliedBy: 'Range Officer B',
        statement: 'Recovery evidence checked.',
        appliedAt: '2026-09-03T01:03:00.000Z',
      });
    }

    function settleCommand() {
      return buildCommand({
        decisionId: RECOVERY_DECISION_ID,
        interruptionId: INTERRUPTION_ID,
        stageIndex: 1,
        seriesIndex: 0,
        expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
        expectedSeriesShotLimit: 5,
        expectedRecordedShots: 5,
        treatment: 'KEEP_RECORDED_SERIES',
        decisionOfficialName: 'Jury Member A',
        decisionRuleReference: '8.8.1(c-d)',
        decidedAt: '2026-09-03T01:02:00.000Z',
        appliedBy: 'Jury Member B',
        statement: 'The full recorded series was checked and retained.',
        appliedAt: '2026-09-03T01:03:00.000Z',
      });
    }

    function expectRejectedRecovery(message: string) {
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({ status: 'error', error: { message } });
      expect(qualificationRecoveryStatePublisher.publishCurrentState).not.toHaveBeenCalled();
      expect(competitionStatePublisher.publishCurrentState).not.toHaveBeenCalled();
      expect(scorePublisher.publishCurrentScore).not.toHaveBeenCalled();
    }

    it.each([null, { runId: RECOVERY_RUN_ID, competitionId: 'another-competition' }])(
      'requires a run from this competition to cancel recovery (found %j)',
      async (run) => {
        vi.mocked(qualificationRecoveryControl.get, { partial: true }).mockReturnValueOnce(run);
        await sendMessage('cancel-qualification-recovery', cancelCommand());
        expect(qualificationRecoveryControl.cancel).not.toHaveBeenCalled();
        expectRejectedRecovery(`Qualification recovery run ${RECOVERY_RUN_ID} does not belong to this competition`);
      },
    );

    it('rejects adjudication when this run already belongs to another competition', async () => {
      vi.mocked(qualificationRecoveryAdjudicationControl.get, { partial: true }).mockReturnValueOnce({
        competitionId: 'another-competition',
      });
      await sendMessage('apply-qualification-recovery', applyCommand());
      expect(qualificationRecoveryAdjudicationControl.apply).not.toHaveBeenCalled();
      expectRejectedRecovery(`Qualification recovery run ${RECOVERY_RUN_ID} does not belong to this competition`);
    });

    it('rejects settlement when this decision already belongs to another competition', async () => {
      vi.mocked(qualificationRecoverySettlementControl.get, { partial: true }).mockReturnValueOnce({
        competitionId: 'another-competition',
      });
      await sendMessage('settle-qualification-recovery', settleCommand());
      expect(qualificationRecoverySettlementControl.apply).not.toHaveBeenCalled();
      expectRejectedRecovery(
        `Qualification recovery decision ${RECOVERY_DECISION_ID} does not belong to this competition`,
      );
    });

    it('does not reinstate a recovery grant if STOP has already cleared during validation', async () => {
      vi.mocked(qualificationRecoveryControl.start).mockImplementationOnce(async (_request, assertStillAllowed) => {
        lastStop = { safetyStopId: 'stop-1', status: 'CLEAR', clearedAt: new Date() } as ReturnType<
          ILaneSafetyStopControl['getState']
        >;
        assertStillAllowed?.();
        throw new Error('Missing firing guard');
      });
      await sendMessage('start-qualification-recovery', startCommand());
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({ status: 'error', error: { code: 'LANE_TIMER_RUN_BLOCKED' } });
      expect(qualificationRecoveryStatePublisher.publishCurrentState).not.toHaveBeenCalled();
    });

    it('blocks recovery if STOP arrives during Lane validation', async () => {
      vi.mocked(qualificationRecoveryControl.start).mockImplementationOnce(async (_request, assertStillAllowed) => {
        await Promise.resolve();
        safetyStopped = true;
        assertStillAllowed?.();
        throw new Error('Missing firing guard');
      });
      await sendMessage('start-qualification-recovery', startCommand());
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({ status: 'error', error: { message: expect.stringContaining('Safety stop') } });
      expect(qualificationRecoveryStatePublisher.publishCurrentState).not.toHaveBeenCalled();
    });

    it('withholds a stale retained state if the Lane leaves before the start returns', async () => {
      const start = vi.mocked(qualificationRecoveryControl.start);
      const initial = start.getMockImplementation()!;
      start.mockImplementationOnce(async (...args) => {
        const result = await initial(...args);
        await handler.unsubscribeFromCompetition();
        return result;
      });
      await sendMessage('start-qualification-recovery', startCommand());
      expect(qualificationRecoveryStatePublisher.publishCurrentState).not.toHaveBeenCalled();
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({ status: 'error', error: { code: 'MQTT_NOT_IN_COMPETITION' } });
    });

    it('starts only this Lane run and publishes its retained state before done', async () => {
      await sendMessage('start-qualification-recovery', startCommand());

      expect(qualificationRecoveryControl.start).toHaveBeenCalledWith(
        {
          runId: RECOVERY_RUN_ID,
          decisionId: RECOVERY_DECISION_ID,
          interruptionId: INTERRUPTION_ID,
          competitionId: COMPETITION_ID,
          stageIndex: 1,
          seriesIndex: 0,
          expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
          expectedSeriesShotLimit: 5,
          expectedRecordedShots: 3,
          authorization: {
            phase: 'SERIES_RECOVERY',
            seriesRecovery: {
              treatment: 'COMPLETE_REMAINING_SHOTS',
              shotsToFire: 2,
              execution: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 48, totalSeconds: 96 },
            },
          },
          loadAt: new Date('2026-09-03T01:00:00.000Z'),
          officialName: 'Jury Member',
          decisionRuleReference: '8.8.1(c-d)',
          decidedAt: new Date('2026-09-03T00:59:00.000Z'),
        },
        expect.any(Function),
      );
      expect(qualificationRecoveryStatePublisher.publishCurrentState).toHaveBeenCalledWith(COMPETITION_ID);
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({ status: 'done', data: { runId: RECOVERY_RUN_ID, status: 'RUNNING' } });
    });

    it('cancels by run ID without sharing the generic timer command', async () => {
      await sendMessage('cancel-qualification-recovery', cancelCommand());

      expect(qualificationRecoveryControl.cancel).toHaveBeenCalledWith({
        runId: RECOVERY_RUN_ID,
        reason: 'Jury cancelled the recovery',
      });
      expect(interruptionControl.resume).not.toHaveBeenCalled();
    });

    it('applies completed recovery evidence through a distinct adjudication command', async () => {
      await sendMessage('apply-qualification-recovery', applyCommand());

      expect(qualificationRecoveryAdjudicationControl.apply).toHaveBeenCalledWith({
        runId: RECOVERY_RUN_ID,
        competitionId: COMPETITION_ID,
        appliedBy: 'Range Officer B',
        statement: 'Recovery evidence checked.',
        appliedAt: new Date('2026-09-03T01:03:00.000Z'),
      });
      expect(competitionStatePublisher.publishCurrentState).toHaveBeenCalledWith(COMPETITION_ID);
      expect(scorePublisher.publishCurrentScore).toHaveBeenCalledWith(COMPETITION_ID);
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({
        status: 'done',
        data: { runId: RECOVERY_RUN_ID, creditedShots: 2, creditedMisses: 1 },
      });
    });

    it('settles a full recorded series without entering recovery firing or score adjudication', async () => {
      await sendMessage('settle-qualification-recovery', settleCommand());

      expect(qualificationRecoverySettlementControl.apply).toHaveBeenCalledWith({
        decisionId: RECOVERY_DECISION_ID,
        competitionId: COMPETITION_ID,
        interruptionId: INTERRUPTION_ID,
        stageIndex: 1,
        seriesIndex: 0,
        expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
        expectedSeriesShotLimit: 5,
        expectedRecordedShots: 5,
        treatment: 'KEEP_RECORDED_SERIES',
        decisionOfficialName: 'Jury Member A',
        decisionRuleReference: '8.8.1(c-d)',
        decidedAt: new Date('2026-09-03T01:02:00.000Z'),
        appliedBy: 'Jury Member B',
        statement: 'The full recorded series was checked and retained.',
        appliedAt: new Date('2026-09-03T01:03:00.000Z'),
      });
      expect(qualificationRecoveryControl.start).not.toHaveBeenCalled();
      expect(qualificationRecoveryAdjudicationControl.apply).not.toHaveBeenCalled();
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({
        status: 'done',
        data: { decisionId: RECOVERY_DECISION_ID, retainedShots: 5 },
      });
    });
  });

  function firingRequest(): MalfunctionFiringRequestPayload {
    return {
      runId: RECOVERY_RUN_ID,
      competitionId: COMPETITION_ID,
      caseId: INTERRUPTION_ID,
      authorizationId: RECOVERY_DECISION_ID,
      participantId: 'athlete-1',
      sessionId: SESSION_ID,
      rulePackFingerprint: 'a'.repeat(64),
      stageIndex: 1,
      seriesIndex: 0,
      recordedShots: 2,
      remedy: 'COMPLETE_REMAINING_SHOTS',
      shotsToFire: 3,
      officialName: 'RO',
      decidedAt: '2026-09-07T00:00:00.000Z',
      loadAt: '2026-09-07T00:01:00.000Z',
    };
  }
  function firingEvidence(request: MalfunctionFiringRequestPayload) {
    return {
      request,
      status: 'COMPLETED',
      captureIssues: [],
      terminalReason: 'Completed',
      startedAt: request.loadAt,
      targetProfileId: 'ISSF_25M_PRECISION',
      shots: [],
    } as unknown as MalfunctionFiringRun;
  }

  describe('isolated malfunction firing commands', () => {
    it('returns validated durable evidence in the ACK without publishing normal scores', async () => {
      await sendMessage('start-malfunction-firing', buildCommand({ request: firingRequest() }));
      expect(malfunctionFiringControl.start).toHaveBeenCalledWith(firingRequest(), expect.any(Function));
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({ status: 'done', data: { evidence: firingEvidence(firingRequest()) } });
      expect(scorePublisher.publishCurrentScore).not.toHaveBeenCalled();
      expect(commandBus.execute).not.toHaveBeenCalled();
    });

    it.each(['start-malfunction-firing', 'read-malfunction-firing', 'cancel-malfunction-firing'])(
      'validates %s before invoking acquisition',
      async (action) => {
        await sendMessage(action, buildCommand({ runId: 'invalid', request: { ...firingRequest(), shotsToFire: 6 } }));
        expect(malfunctionFiringControl.start).not.toHaveBeenCalled();
        expect(malfunctionFiringControl.read).not.toHaveBeenCalled();
        expect(malfunctionFiringControl.cancel).not.toHaveBeenCalled();
        const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
        expect(ack).toMatchObject({ status: 'error', error: { code: 'MQTT_COMMAND_VALIDATION_FAILED' } });
      },
    );

    it('rejects a cross-competition authorization before execution', async () => {
      await sendMessage(
        'start-malfunction-firing',
        buildCommand({ request: { ...firingRequest(), competitionId: LANE_ID } }),
      );
      expect(malfunctionFiringControl.start).not.toHaveBeenCalled();
    });

    it('blocks firing after leaving and rejoining the same competition during preparation', async () => {
      vi.mocked(malfunctionFiringControl.start).mockImplementationOnce(async (request, assertStillAllowed) => {
        await handler.unsubscribeFromCompetition();
        await handler.subscribeToCompetition(COMPETITION_ID);
        assertStillAllowed?.();
        return firingEvidence(request);
      });
      await sendMessage('start-malfunction-firing', buildCommand({ request: firingRequest() }));
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({ status: 'error', error: { code: 'MQTT_NOT_IN_COMPETITION' } });
    });

    it('blocks firing when a reserve transfer starts during preparation', async () => {
      vi.mocked(malfunctionFiringControl.start).mockImplementationOnce(async (request, assertStillAllowed) => {
        vi.mocked(reserveTransferControl.assertMutationAllowed).mockImplementation(() => {
          throw new Error('Transfer pending');
        });
        assertStillAllowed?.();
        return firingEvidence(request);
      });
      await sendMessage('start-malfunction-firing', buildCommand({ request: firingRequest() }));
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({ status: 'error', error: { message: 'Transfer pending' } });
    });

    it('allows evidence retrieval and cancellation during STOP while blocking new firing', async () => {
      safetyStopped = true;
      await sendMessage('start-malfunction-firing', buildCommand({ request: firingRequest() }));
      expect(malfunctionFiringControl.start).not.toHaveBeenCalled();
      guard.clear();
      await sendMessage('read-malfunction-firing', buildCommand({ runId: RECOVERY_RUN_ID }));
      expect(malfunctionFiringControl.read).toHaveBeenCalledWith(COMPETITION_ID, RECOVERY_RUN_ID);
      guard.clear();
      await sendMessage('cancel-malfunction-firing', buildCommand({ runId: RECOVERY_RUN_ID, reason: 'Official stop' }));
      expect(malfunctionFiringControl.cancel).toHaveBeenCalledWith(
        COMPETITION_ID,
        RECOVERY_RUN_ID,
        'Official stop',
        undefined,
      );
      const ack = JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1] as string);
      expect(ack).toMatchObject({ status: 'done', data: { evidence: { status: 'CANCELLED' } } });
    });
  });

  describe('command gates', () => {
    const TRANSFER_PENDING = 'Complete or cancel the pending reserve transfer before changing Lane state';
    const timerCommand = buildCommand({
      interruptionId: INTERRUPTION_ID,
      pausedAt: new Date().toISOString(),
      timerStartAt: new Date().toISOString(),
      authorizedRemainingSeconds: 100,
      unlimitedSightingShots: false,
    });

    function acknowledgements(): { status: string; error?: { code: string; message: string } }[] {
      return vi
        .mocked(mqttClient.publish)
        .mock.calls.filter((call) => (call[0] as string).includes('/acknowledgement'))
        .map((call) => JSON.parse(call[1] as string));
    }

    function pendTransfer(): void {
      vi.mocked(reserveTransferControl.assertMutationAllowed).mockImplementation(() => {
        throw new Error(TRANSFER_PENDING);
      });
    }

    it.each(['activation', 'replay'])(
      'stops publishing a reserve transfer if the Lane rejoins during %s',
      async (step) => {
        const transfer = {
          operation: 'ACTIVATE_TARGET',
          id: '98eb3b40-e4c8-4a26-8057-25001b5b60ac',
          digest: 'a'.repeat(64),
          sourceRetired: true,
        };
        const rejoin = async () => {
          await handler.unsubscribeFromCompetition();
          await handler.subscribeToCompetition(COMPETITION_ID);
        };
        vi.mocked(reserveTransferControl.execute).mockImplementationOnce(async () => {
          if (step === 'activation') await rejoin();
          return {
            version: 1,
            request: {
              id: transfer.id,
              competitionId: COMPETITION_ID,
              sourceLaneId: '00bc945e-a129-4ed3-bdb1-52099be8a2be',
              destinationLaneId: LANE_ID,
              officialName: 'Referee',
              statement: 'Target unavailable',
            },
            sourceSafetyStopId: 'd8b8c7ff-5656-475e-91b3-21b62763f469',
            capturedAt: new Date().toISOString(),
            summary: {
              athleteId: 'athlete-1',
              athleteName: 'Athlete',
              matchShots: 1,
              totalScoreX10: 100,
              remainingSeconds: 240,
              rulePackFingerprint: 'b'.repeat(64),
            },
            competitionJson: '{}',
            sessionJson: '{}',
            assignmentJson: '{}',
            digest: transfer.digest,
          };
        });
        if (step === 'replay') replayTransferredSession.mockImplementationOnce(rejoin);

        await sendMessage('reserve-lane-transfer', buildCommand({ transfer }));

        expect(reserveTransferControl.execute).toHaveBeenCalledExactlyOnceWith(COMPETITION_ID, transfer);
        expect(replayTransferredSession.mock.calls).toEqual(step === 'activation' ? [] : [[COMPETITION_ID]]);
        expect(competitionStatePublisher.publishCurrentState).not.toHaveBeenCalled();
        expect(scorePublisher.publishCurrentScore).not.toHaveBeenCalled();
        expect(acknowledgements()).toMatchObject([
          { status: 'executing' },
          { status: 'error', error: { code: 'MQTT_NOT_IN_COMPETITION' } },
        ]);
      },
    );

    it('does not publish retirement snapshots if the Lane leaves while finishing the Final', async () => {
      const final = buildCompetitionState({ id: COMPETITION_ID, sessionId: SESSION_ID, config: AR60_FINAL.config });
      vi.mocked(competitionRepo.findById).mockResolvedValueOnce(final.startStage());
      vi.mocked(commandBus.execute).mockImplementationOnce(() => handler.unsubscribeFromCompetition());

      await sendMessage(
        'retire-finalist',
        buildCommand({
          checkpointId: '79c6618c-d9fd-40a1-b8ed-0ee9a1d84401',
          rank: 8,
          afterShot: 12,
        }),
      );

      expect(commandBus.execute).toHaveBeenCalledExactlyOnceWith(FinishCompetitionToken, {
        competitionId: COMPETITION_ID,
      });
      expect(competitionStatePublisher.publishCurrentState).not.toHaveBeenCalled();
      expect(scorePublisher.publishCurrentScore).not.toHaveBeenCalled();
      expect(acknowledgements()).toMatchObject([
        { status: 'executing' },
        { status: 'error', error: { code: 'MQTT_NOT_IN_COMPETITION' } },
      ]);
    });

    it.each([
      ['rejoining', 'MQTT_NOT_IN_COMPETITION'],
      ['safety clearance', 'LANE_TIMER_RUN_BLOCKED'],
    ])('keeps a scheduled resume pending after %s before the authorized start', async (action, code) => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      try {
        const storage = createMockStorage();
        const events = createMockEventBus();
        const clock = new LaneTimerService(competitionRepo, events, storage);
        const sessions = createMockSessionRepository();
        const session = buildSession();
        vi.mocked(sessions.findById).mockResolvedValue(session);
        const active = buildCompetitionState({ id: COMPETITION_ID, sessionId: session.id }).startStage();
        vi.mocked(competitionRepo.findById).mockResolvedValue(active);
        const control = new CompetitionInterruptionService(
          new LocalCompetitionInterruptionRepository(storage),
          competitionRepo,
          clock,
          commandBus,
          events,
          sessions,
        );
        await control.pause({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID, pausedAt: new Date() });
        vi.mocked(interruptionControl.resume).mockImplementation(control.resume.bind(control));

        await sendMessage('resume-timer', {
          ...timerCommand,
          timerStartAt: new Date(Date.now() + 2_000).toISOString(),
        });
        expect(acknowledgements()).toMatchObject([{ status: 'executing' }]);
        expect(control.get(COMPETITION_ID)?.status).toBe('RESUME_PENDING');
        if (action === 'rejoining') {
          await handler.unsubscribeFromCompetition();
          await handler.subscribeToCompetition(COMPETITION_ID);
        } else {
          lastStop = { safetyStopId: 'stop-1', status: 'CLEAR', clearedAt: new Date() } as ReturnType<
            ILaneSafetyStopControl['getState']
          >;
        }
        await vi.advanceTimersByTimeAsync(2_000);

        expect(clock.sample(COMPETITION_ID)).toBeNull();
        expect(control.get(COMPETITION_ID)?.status).toBe('RESUME_PENDING');
        expect(competitionStatePublisher.publishCurrentState).not.toHaveBeenCalled();
        expect(acknowledgements()).toMatchObject([{ status: 'executing' }, { status: 'error', error: { code } }]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('cancels an assignment if the Lane rejoins the same competition during the executing ACK', async () => {
      mqttClient.publish.mockImplementationOnce(async () => {
        await handler.unsubscribeFromCompetition();
        await handler.subscribeToCompetition(COMPETITION_ID);
      });

      await sendMessage('assign-athlete', buildCommand({ athlete: null }));

      expect(laneAssignments.assign).not.toHaveBeenCalled();
      expect(acknowledgements()).toMatchObject([
        { status: 'executing' },
        { status: 'error', error: { code: 'MQTT_NOT_IN_COMPETITION' } },
      ]);
    });

    it('does not reset a session if the Lane leaves during the competition lookup', async () => {
      vi.mocked(competitionRepo.findById).mockImplementationOnce(async () => {
        await handler.unsubscribeFromCompetition();
        return buildCompetitionState({ id: COMPETITION_ID, sessionId: SESSION_ID });
      });

      await sendMessage('reset-session', buildCommand());

      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(scorePublisher.publishCurrentScore).not.toHaveBeenCalled();
      expect(acknowledgements()).toMatchObject([
        { status: 'executing' },
        { status: 'error', error: { code: 'MQTT_NOT_IN_COMPETITION' } },
      ]);
    });

    it.each([
      ['leaving the competition', 'MQTT_NOT_IN_COMPETITION'],
      ['stopping', 'MQTT_COMMAND_EXECUTION_FAILED'],
      ['clearing a new STOP', 'LANE_TIMER_RUN_BLOCKED'],
      ['starting a transfer', 'MQTT_COMMAND_EXECUTION_FAILED'],
    ])('keeps authorized sighting when %s during the MATCH mode lookup', async (change, code) => {
      const sessions = createMockSessionRepository();
      const session = buildSession();
      vi.mocked(sessions.findById).mockResolvedValue(session);
      const active = buildCompetitionState({ id: COMPETITION_ID, sessionId: session.id })
        .startStage()
        .endStage()
        .advanceToNextStage()
        .startNextSeries();
      vi.mocked(competitionRepo.findById).mockResolvedValue(active);
      const timer = createMockTimerService();
      vi.mocked(timer.pause).mockResolvedValue({ remainingSeconds: 240, totalSeconds: 600 });
      const events = createMockEventBus();
      const control = new CompetitionInterruptionService(
        new LocalCompetitionInterruptionRepository(createMockStorage()),
        competitionRepo,
        timer,
        commandBus,
        events,
        sessions,
      );
      const identity = { competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID };
      await control.pause({ ...identity, pausedAt: new Date() });
      const sighting = await control.resume({
        ...identity,
        timerStartAt: new Date(),
        authorizedRemainingSeconds: 240,
        unlimitedSightingShots: true,
      });
      vi.mocked(interruptionControl.resumeMatch).mockImplementation(control.resumeMatch.bind(control));
      vi.mocked(commandBus.execute).mockClear();
      vi.mocked(events.emit).mockClear();
      vi.mocked(sessions.findById).mockImplementationOnce(async () => {
        if (change === 'leaving the competition') await handler.unsubscribeFromCompetition();
        else if (change === 'stopping') safetyStopped = true;
        else if (change === 'starting a transfer') pendTransfer();
        else
          lastStop = { safetyStopId: 'stop-1', status: 'CLEAR', clearedAt: new Date() } as ReturnType<
            ILaneSafetyStopControl['getState']
          >;
        return session;
      });
      await sendMessage('resume-match', buildCommand({ interruptionId: INTERRUPTION_ID }));

      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(control.get(COMPETITION_ID)).toEqual(sighting);
      expect(events.emit).not.toHaveBeenCalled();
      expect(competitionStatePublisher.publishCurrentState).not.toHaveBeenCalled();
      expect(acknowledgements()).toMatchObject([{ status: 'executing' }, { status: 'error', error: { code } }]);
    });

    it('refuses a blocked action during a pending transfer before checking the safety stop', async () => {
      pendTransfer();
      safetyStopped = true;
      await sendMessage('resume-timer', timerCommand);
      expect(interruptionControl.resume).not.toHaveBeenCalled();
      expect(acknowledgements()).toEqual([
        expect.objectContaining({ status: 'executing' }),
        expect.objectContaining({
          status: 'error',
          error: { code: 'MQTT_COMMAND_EXECUTION_FAILED', message: TRANSFER_PENDING },
        }),
      ]);
    });

    it('refuses an action that the safety stop does not block during a pending transfer', async () => {
      pendTransfer();
      await sendMessage('pause-timer', timerCommand);
      expect(interruptionControl.pause).not.toHaveBeenCalled();
      expect(acknowledgements().at(-1)).toMatchObject({ status: 'error', error: { message: TRANSFER_PENDING } });
    });

    it('reads firing evidence during a pending transfer and a safety stop', async () => {
      pendTransfer();
      safetyStopped = true;
      await sendMessage('read-malfunction-firing', buildCommand({ runId: RECOVERY_RUN_ID }));
      expect(malfunctionFiringControl.read).toHaveBeenCalledOnce();
      expect(acknowledgements().map((ack) => ack.status)).toEqual(['executing', 'done']);
    });

    it('refuses only the actions the safety stop blocks', async () => {
      safetyStopped = true;
      await sendMessage('resume-timer', timerCommand);
      expect(acknowledgements().at(-1)).toMatchObject({
        status: 'error',
        error: {
          code: 'MQTT_COMMAND_EXECUTION_FAILED',
          message: 'Safety stop unknown is active; resume-timer is blocked',
        },
      });
      await sendMessage('pause-timer', { ...timerCommand, commandId: 'c4444444-4444-4444-a444-444444444444' });
      expect(interruptionControl.pause).toHaveBeenCalledOnce();
      expect(acknowledgements().at(-1)).toMatchObject({ status: 'done' });
    });

    it('leaves a Lane interruption to the action', async () => {
      vi.mocked(interruptionControl.get).mockReturnValue({
        interruptionId: INTERRUPTION_ID,
        status: 'PAUSED',
      } as ReturnType<ICompetitionInterruptionControl['get']>);
      await sendMessage('assign-athlete', buildCommand({ athlete: null }));
      expect(laneAssignments.assign).toHaveBeenCalledWith(COMPETITION_ID, null, expect.any(Function));
    });
  });

  describe('2-phase ACK', () => {
    it('sends executing then done ACK on success', async () => {
      const cmd = buildCommand({ athlete: null });

      await sendMessage('assign-athlete', cmd);

      const publishCalls = (mqttClient.publish as Mock).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement'));

      expect(ackCalls.length).toBe(2);

      const executingAck = JSON.parse(ackCalls[0]![1] as string);
      expect(executingAck.status).toBe('executing');

      const doneAck = JSON.parse(ackCalls[1]![1] as string);
      expect(doneAck.status).toBe('done');
    });

    it('sends error ACK on failure', async () => {
      vi.mocked(laneAssignments.assign).mockRejectedValue(new Error('failed'));
      const cmd = buildCommand({ athlete: null });

      await sendMessage('assign-athlete', cmd);

      const publishCalls = (mqttClient.publish as Mock).mock.calls;
      const ackCalls = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/acknowledgement'));

      expect(ackCalls.length).toBe(2);
      const errorAck = JSON.parse(ackCalls[1]![1] as string);
      expect(errorAck.status).toBe('error');
    });
  });

  describe('ACK topic format', () => {
    it('uses correct per-lane ACK topic', async () => {
      const cmd = buildCommand({ athlete: null });

      await sendMessage('assign-athlete', cmd);

      const expectedAckTopic = `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/assign-athlete/acknowledgement`;
      const publishCalls = (mqttClient.publish as Mock).mock.calls;
      expect(publishCalls[0]![0]).toBe(expectedAckTopic);
    });
  });

  describe('unknown action', () => {
    it('sends error ACK for unknown action', async () => {
      await sendMessage('unknown', buildCommand());

      const publishCalls = (mqttClient.publish as Mock).mock.calls;
      const ackPayload = JSON.parse(publishCalls[0]![1] as string);
      expect(ackPayload.status).toBe('error');
      expect(ackPayload.error.code).toBe('MQTT_UNKNOWN_COMMAND_ACTION');
    });
  });
  it('propagates connected unsubscribe failures and permits a retry', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);
    vi.mocked(mqttClient.unsubscribe).mockRejectedValueOnce(new Error('unsubscribe failed'));
    await expect(handler.unsubscribeFromCompetition()).rejects.toThrow('unsubscribe failed');
    await expect(handler.unsubscribeFromCompetition()).resolves.toBeUndefined();
    expect(mqttClient.unsubscribe).toHaveBeenCalledTimes(2);
  });

  it('tolerates unsubscribe failures after transport disconnection', async () => {
    await handler.subscribeToCompetition(COMPETITION_ID);
    vi.mocked(mqttClient.isConnected).mockReturnValue(false);
    vi.mocked(mqttClient.unsubscribe).mockRejectedValueOnce(new Error('disconnected'));
    await expect(handler.unsubscribeFromCompetition()).resolves.toBeUndefined();
  });
});
