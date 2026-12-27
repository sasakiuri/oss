// SPDX-License-Identifier: Apache-2.0
import { laneRetainedCompetitionTopics } from '@sasakiuri/saika-protocol/topics';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { LaneAssignments } from '@/main/modules/lane-assignment';
import { StoredLaneAssignment } from '@/main/modules/lane-assignment/infra/StoredLaneAssignment';
import type { HardwareStatePublisher } from '@/main/modules/mqtt/application/HardwareStatePublisher';
import { LaneAssignmentPublisher } from '@/main/modules/mqtt/application/LaneAssignmentPublisher';
import { LaneCompetitionStatePublisher } from '@/main/modules/mqtt/application/LaneCompetitionStatePublisher';
import { LaneScorePublisher } from '@/main/modules/mqtt/application/LaneScorePublisher';
import { QualificationRecoveryStatePublisher } from '@/main/modules/mqtt/application/QualificationRecoveryStatePublisher';
import { laneRetainedTopics, type RetainedTopic } from '@/main/modules/mqtt/application/RetainedTopic';
import { RetainPublisher, type RetainPublisherDeps } from '@/main/modules/mqtt/application/RetainPublisher';
import { TimedTargetStatePublisher } from '@/main/modules/mqtt/application/TimedTargetStatePublisher';
import type { IQualificationRecoveryControl } from '@/main/modules/qualification-recovery';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Shot } from '@/main/modules/session/domain/Shot';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { ITimedTargetControl, TimedTargetState } from '@/main/modules/timed-target';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';

import { flushPromises } from '../../../../helpers/flushPromises';
import {
  createMockMqttClient,
  createMockCompetitionRepository,
  createMockSessionRepository,
  createMockStorage,
} from '../../../../helpers/mockDependencies';

// ── mock logger ────────────────────────────────────────────────
const mockLogger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => mockLogger,
}));

const mockCompetition = {
  id: 'comp-uuid',
  sessionId: 'session-uuid',
  phase: 'ACTIVE',
  currentStageIndex: 1,
  currentSeriesIndex: 2,
  seriesShotCount: 5,
  config: {
    name: 'Qualification',
    shotsPerSeries: 10,
    acc: 'DECIMAL',
    stages: [
      { name: 'Sighting', scored: false, series: [{ maxShots: 0 }] },
      { name: '1st Stage', scored: true, series: [{ maxShots: 10 }, { maxShots: 10 }, { maxShots: 10 }] },
    ],
  },
} as unknown as CompetitionState;

function createTestShot(timestamp: Date, shotNumber: number, shootOff?: { runId: string; iteration: number }): Shot {
  return Shot.create({
    impactPoint: new ImpactPoint(1.0, -1.0),
    score: new Score(102),
    mode: shootOff ? Mode.sighting() : Mode.match(),
    timestamp,
    shotNumber,
    seriesNumber: 1,
    competitionContext: {
      competitionId: 'comp-uuid',
      stageIndex: 1,
      seriesIndex: 0,
      ...(shootOff ? { shootOff } : {}),
    },
    innerTen: false,
  });
}

function createMockSession(shots: Shot[]) {
  return {
    id: 'session-uuid',
    allShots: shots,
  };
}

function createIdleStatePublisher(): { publishCurrentState: () => Promise<void>; clear: () => Promise<void> } {
  return { publishCurrentState: vi.fn().mockResolvedValue(undefined), clear: vi.fn().mockResolvedValue(undefined) };
}

interface TopicPublishers {
  competitionStatePublisher: Pick<LaneCompetitionStatePublisher, 'publishCurrentState' | 'clear'>;
  scorePublisher: Pick<LaneScorePublisher, 'publishCurrentScore' | 'clear'>;
  assignmentPublisher: Pick<LaneAssignmentPublisher, 'publishCurrentAssignment' | 'clear'>;
  timedTargetStatePublisher: Pick<TimedTargetStatePublisher, 'publishCurrentState' | 'clear'>;
  qualificationRecoveryStatePublisher: Pick<QualificationRecoveryStatePublisher, 'publishCurrentState' | 'clear'>;
}

/** The retained topics mqtt.module publishes, with idle Lane-owned topics. */
function retainedTopics(publishers: TopicPublishers): readonly RetainedTopic[] {
  return laneRetainedTopics({
    safetyState: createIdleStatePublisher(),
    rangeOfficerRequest: createIdleStatePublisher(),
    qualificationMalfunctionSignal: createIdleStatePublisher(),
    estComplaintSignal: createIdleStatePublisher(),
    competitionState: publishers.competitionStatePublisher,
    score: publishers.scorePublisher,
    assignment: publishers.assignmentPublisher,
    timedTargetState: publishers.timedTargetStatePublisher,
    qualificationRecoveryState: publishers.qualificationRecoveryStatePublisher,
  });
}

type RetainPublisherOverrides = Partial<
  TopicPublishers & Pick<RetainPublisherDeps, 'shotOwnedElsewhere' | 'canPublishCompetition' | 'retainedTopics'>
>;

describe('RetainPublisher', () => {
  let mqttClient: ReturnType<typeof createMockMqttClient>;
  let storage: ILocalStorage;
  let laneIdentity: Pick<LaneIdentity, 'laneId'>;
  let competitionRepository: ICompetitionRepository;
  let sessionRepository: ISessionRepository;
  let hardwarePublisher: HardwareStatePublisher;
  let competitionStatePublisher: LaneCompetitionStatePublisher;
  let scorePublisher: LaneScorePublisher;
  let assignmentPublisher: LaneAssignmentPublisher;
  let retainPublisher: RetainPublisher;

  function createRetainPublisher(overrides: RetainPublisherOverrides = {}): RetainPublisher {
    const deps = {
      competitionStatePublisher,
      scorePublisher,
      assignmentPublisher,
      timedTargetStatePublisher: createIdleStatePublisher(),
      qualificationRecoveryStatePublisher: createIdleStatePublisher(),
      shotOwnedElsewhere: (_shotId: string) => false,
      ...overrides,
    };
    return new RetainPublisher({
      mqttClient,
      laneIdentity,
      competitionRepository,
      sessionRepository,
      hardwarePublisher,
      retainedTopics: overrides.retainedTopics ?? retainedTopics(deps),
      competitionStatePublisher: deps.competitionStatePublisher,
      shotOwnedElsewhere: deps.shotOwnedElsewhere,
      canPublishCompetition: overrides.canPublishCompetition ?? (() => true),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mqttClient = createMockMqttClient();
    storage = createMockStorage();
    laneIdentity = { laneId: () => 'lane-uuid' };
    competitionRepository = createMockCompetitionRepository('unconfigured');
    vi.mocked(competitionRepository.findActive).mockResolvedValue(mockCompetition);
    sessionRepository = createMockSessionRepository();
    hardwarePublisher = {
      publishState: vi.fn(),
    } as unknown as HardwareStatePublisher;
    competitionStatePublisher = {
      publishCurrentState: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
    } as unknown as LaneCompetitionStatePublisher;
    scorePublisher = {
      publishCurrentScore: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
    } as unknown as LaneScorePublisher;
    assignmentPublisher = {
      publishCurrentAssignment: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
    } as unknown as LaneAssignmentPublisher;

    retainPublisher = createRetainPublisher();
    retainPublisher.registerCallbacks();
  });

  it('preserves missing impact coordinates when replaying a transferred session', async () => {
    const original = createTestShot(new Date(), 1);
    const shot = Shot.reconstruct({ ...original, impactPoint: null, score: Score.miss() });
    vi.mocked(sessionRepository.findById).mockResolvedValue(createMockSession([shot]) as never);
    vi.mocked(competitionRepository.findById).mockResolvedValue(mockCompetition);
    await retainPublisher.replayTransferredSession(mockCompetition.id);
    const payload = JSON.parse(mqttClient.publish.mock.calls[0]![1]);
    expect(payload).toMatchObject({ x: null, y: null, isReplay: true, stageIndex: 1, seriesIndex: 0 });
  });

  it.each([
    ['no competition is active', null],
    ['another competition is active', { ...mockCompetition, id: 'other-comp-uuid' }],
  ])('replays a transferred session against its own competition when %s', async (_case, active) => {
    vi.mocked(competitionRepository.findActive).mockResolvedValue(active as CompetitionState | null);
    vi.mocked(competitionRepository.findById).mockResolvedValue(mockCompetition);
    vi.mocked(sessionRepository.findById).mockResolvedValue(
      createMockSession([createTestShot(new Date(1000), 1), createTestShot(new Date(2000), 2)]) as never,
    );

    await retainPublisher.replayTransferredSession(mockCompetition.id);

    const payloads = vi.mocked(mqttClient.publish).mock.calls.map(([topic, body]) => ({
      topic,
      ...JSON.parse(body as string),
    }));
    expect(payloads).toMatchObject([
      { topic: 'saika/competition/comp-uuid/lane/lane-uuid/shot', competitionId: 'comp-uuid', shotNumberInSeries: 1 },
      { topic: 'saika/competition/comp-uuid/lane/lane-uuid/shot', competitionId: 'comp-uuid', shotNumberInSeries: 2 },
    ]);
  });

  it.each(['different competition', 'missing session', 'different session'] as const)(
    'rejects a transfer with a %s',
    async (problem) => {
      vi.mocked(competitionRepository.findById).mockResolvedValue(
        problem === 'different competition'
          ? ({ ...mockCompetition, id: 'another' } as CompetitionState)
          : mockCompetition,
      );
      const session = createMockSession([createTestShot(new Date(1000), 1)]);
      vi.mocked(sessionRepository.findById).mockResolvedValue(
        (problem === 'missing session'
          ? null
          : { ...session, id: problem === 'different session' ? 'another' : session.id }) as never,
      );
      await expect(retainPublisher.replayTransferredSession(mockCompetition.id)).rejects.toThrow('Transferred');
      expect(mqttClient.publish).not.toHaveBeenCalled();
    },
  );

  it.each(['competition', 'session', 'first shot', 'last shot', 'Lane change'] as const)(
    'does not send transferred shots or acknowledge delivery on a replacement connection during %s',
    async (step) => {
      const destination = { brokerUrl: 'mqtt://first:1883', laneId: laneIdentity.laneId() };
      retainPublisher.registerCallbacks(true, destination);
      const replace = async () => {
        await retainPublisher.recordManualDisconnect();
        retainPublisher.registerCallbacks(true, { ...destination, brokerUrl: 'mqtt://other:1883' });
      };
      vi.mocked(competitionRepository.findById).mockImplementation(async () => {
        if (step === 'competition') await replace();
        return mockCompetition;
      });
      vi.mocked(sessionRepository.findById).mockImplementation(async () => {
        if (step === 'session') await replace();
        if (step === 'Lane change') laneIdentity.laneId = () => 'other';
        return createMockSession([createTestShot(new Date(1000), 1), createTestShot(new Date(2000), 2)]) as never;
      });
      const expected = step === 'first shot' ? 1 : step === 'last shot' ? 2 : 0;
      mqttClient.publish.mockImplementation(async () => {
        if (mqttClient.publish.mock.calls.length === expected) await replace();
      });
      await expect(retainPublisher.replayTransferredSession(mockCompetition.id)).rejects.toThrow('transferred session');
      expect(mqttClient.publish).toHaveBeenCalledTimes(expected);
    },
  );

  it('does not acknowledge a transferred session when a manual disconnect interrupts delivery', async () => {
    retainPublisher.registerCallbacks(true, { brokerUrl: 'mqtt://original:1883', laneId: laneIdentity.laneId() });
    await retainPublisher.republish();
    vi.mocked(competitionRepository.findById).mockResolvedValue(mockCompetition);
    vi.mocked(sessionRepository.findById).mockResolvedValue(
      createMockSession([createTestShot(new Date(1000), 1), createTestShot(new Date(2000), 2)]) as never,
    );
    mqttClient.publish.mockImplementationOnce(async () => {
      await retainPublisher.recordManualDisconnect();
    });
    await expect(retainPublisher.replayTransferredSession(mockCompetition.id)).rejects.toThrow('connection closed');
    expect(mqttClient.publish).toHaveBeenCalledOnce();
  });

  it('should register onConnect and onDisconnect callbacks', () => {
    expect(mqttClient.onConnect).toHaveBeenCalled();
    expect(mqttClient.onDisconnect).toHaveBeenCalled();
  });

  it('replays the current session from the epoch on the first explicit connect publication', async () => {
    const shot = createTestShot(new Date('2026-01-01T00:00:00Z'), 1);
    vi.mocked(sessionRepository.findById).mockResolvedValue(createMockSession([shot]) as never);
    await retainPublisher.republish();
    expect(hardwarePublisher.publishState).toHaveBeenCalled();
    expect(competitionStatePublisher.publishCurrentState).toHaveBeenCalled();
    expect(scorePublisher.publishCurrentScore).toHaveBeenCalled();
    expect(assignmentPublisher.publishCurrentAssignment).toHaveBeenCalled();
    const shotCount = mqttClient.publish.mock.calls.length;
    await retainPublisher.republish();
    expect(mqttClient.publish).toHaveBeenCalledTimes(shotCount);
    const payload = JSON.parse(mqttClient.publish.mock.calls[0]![1]);
    expect(payload).toMatchObject({ shotId: shot.id, timestamp: shot.timestamp.toISOString(), isReplay: true });
  });

  it('should NOT republish on initial connect', () => {
    mqttClient.emitConnect();

    expect(hardwarePublisher.publishState).not.toHaveBeenCalled();
    expect(competitionStatePublisher.publishCurrentState).not.toHaveBeenCalled();
  });

  it('should republish all retain topics on reconnect', async () => {
    // Initial connect
    mqttClient.emitConnect();

    // Disconnect
    mqttClient.emitDisconnect();

    // Reconnect
    mqttClient.emitConnect();

    await vi.waitFor(() => {
      expect(hardwarePublisher.publishState).toHaveBeenCalled();
      expect(assignmentPublisher.publishCurrentAssignment).toHaveBeenCalledWith(mockCompetition.id);
    });

    expect(competitionStatePublisher.publishCurrentState).toHaveBeenCalled();
    expect(scorePublisher.publishCurrentScore).toHaveBeenCalled();
  });

  it('should wait for retained state and score before publishing the assignment', async () => {
    let resolveScore!: () => void;
    const pendingScore = new Promise<void>((resolve) => {
      resolveScore = resolve;
    });
    vi.mocked(scorePublisher.publishCurrentScore).mockReturnValueOnce(pendingScore);

    const republishPromise = retainPublisher.republish();
    await vi.waitFor(() => {
      expect(scorePublisher.publishCurrentScore).toHaveBeenCalledOnce();
    });

    expect(assignmentPublisher.publishCurrentAssignment).not.toHaveBeenCalled();

    resolveScore();
    await republishPromise;

    expect(assignmentPublisher.publishCurrentAssignment).toHaveBeenCalledWith(mockCompetition.id);
  });

  it('should reject republish when retained score publication fails', async () => {
    vi.mocked(scorePublisher.publishCurrentScore).mockRejectedValueOnce(new Error('broker unavailable'));

    await expect(retainPublisher.republish()).rejects.toThrow('broker unavailable');

    expect(assignmentPublisher.publishCurrentAssignment).not.toHaveBeenCalled();
  });

  async function disconnectAt(at: Date, publisher = retainPublisher) {
    if (publisher !== retainPublisher) publisher.registerCallbacks();
    mqttClient.emitConnect();
    await publisher.republish();
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(at);
      mqttClient.emitDisconnect();
    } finally {
      vi.useRealTimers();
    }
  }

  it('should replay backlog shots with isReplay=true on reconnect', async () => {
    await disconnectAt(new Date('2026-02-24T12:00:00Z'));
    const shot1 = createTestShot(new Date('2026-02-24T12:01:00Z'), 1);
    const shot2 = createTestShot(new Date('2026-02-24T12:02:00Z'), 2);
    const oldShot = createTestShot(new Date('2026-02-24T11:50:00Z'), 3);
    const session = createMockSession([oldShot, shot1, shot2]);

    (sessionRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue(session);

    await retainPublisher.republish();

    // Should publish 2 shots (after disconnectTime), not the old one
    const publishCalls = mqttClient.publish.mock.calls;
    const shotPublishes = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/shot'));

    expect(shotPublishes).toHaveLength(2);

    const payload1 = JSON.parse(shotPublishes[0]![1] as string);
    expect(payload1.isReplay).toBe(true);
    expect(payload1.shotId).toBe(shot1.id);
    expect(payload1.shotNumberInSeries).toBe(1);
    expect(payload1.stageIndex).toBe(1);
    expect(payload1.seriesIndex).toBe(0);

    const payload2 = JSON.parse(shotPublishes[1]![1] as string);
    expect(payload2.isReplay).toBe(true);
    expect(payload2.shotId).toBe(shot2.id);
    expect(payload2.shotNumberInSeries).toBe(2);
  });

  it('uses Lane receipt time to select the backlog and preserves the target timestamp on replay', async () => {
    await disconnectAt(new Date('2026-02-24T12:00:00Z'));
    const delayed = Shot.reconstruct({
      ...createTestShot(new Date(1000), 1),
      receivedAt: new Date('2026-02-24T12:01:00Z'),
    });
    const ahead = Shot.reconstruct({
      ...createTestShot(new Date('2026-02-24T12:02:00Z'), 2),
      receivedAt: new Date(2000),
    });
    vi.mocked(sessionRepository.findById).mockResolvedValue(createMockSession([delayed, ahead]) as never);

    await retainPublisher.republish();

    expect(mqttClient.publish).toHaveBeenCalledOnce();
    expect(JSON.parse(vi.mocked(mqttClient.publish).mock.calls[0]![1])).toMatchObject({
      shotId: delayed.id,
      timestamp: delayed.timestamp.toISOString(),
      receivedAt: delayed.receivedAt.toISOString(),
      isReplay: true,
    });
  });

  it.each(['before', 'after'])(
    'joins the recovered replay when a queued shot settles %s the connect event',
    async (order) => {
      mqttClient.emitConnect();
      const shot = createTestShot(new Date(), 1);
      vi.mocked(sessionRepository.findById).mockResolvedValue(createMockSession([shot]) as never);
      let acknowledge!: () => void;
      mqttClient.publish.mockImplementationOnce(() => new Promise<void>((resolve) => (acknowledge = resolve)));
      const initial = retainPublisher.republish();
      await vi.waitFor(() => expect(mqttClient.publish).toHaveBeenCalledOnce());
      mqttClient.emitDisconnect();
      // MQTT.js marks the new socket connected before finishing the outgoing QoS 1 queue.
      if (order === 'after') mqttClient.emitConnect();
      acknowledge();
      await initial;
      if (order === 'before') mqttClient.emitConnect();
      await flushPromises();
      expect(mqttClient.publish).toHaveBeenCalledTimes(2);
      expect(hardwarePublisher.publishState).toHaveBeenCalledTimes(2);
      expect(competitionStatePublisher.publishCurrentState).toHaveBeenCalledTimes(3);
    },
  );

  it('retains the backlog when a second disconnect interrupts replay', async () => {
    await disconnectAt(new Date('2026-02-24T12:00:00Z'));
    const first = createTestShot(new Date('2026-02-24T12:01:00Z'), 1);
    const missed = createTestShot(new Date('2026-02-24T12:02:00Z'), 2);
    vi.mocked(sessionRepository.findById).mockResolvedValue(createMockSession([first, missed]) as never);
    vi.mocked(mqttClient.publish).mockImplementationOnce(async () => {
      mqttClient.isConnected.mockReturnValue(false);
      mqttClient.emitDisconnect();
    });

    await expect(retainPublisher.republish()).rejects.toThrow('MQTT disconnected during replay');
    expect(mqttClient.publish).toHaveBeenCalledOnce();
    vi.mocked(mqttClient.publish).mockClear();
    mqttClient.isConnected.mockReturnValue(true);

    await retainPublisher.republish();
    expect(vi.mocked(mqttClient.publish).mock.calls.map(([, payload]) => JSON.parse(payload).shotId)).toEqual([
      first.id,
      missed.id,
    ]);
  });

  it('does not replay shots durably owned by an isolated acquisition workflow', async () => {
    const disconnectTime = new Date('2026-02-24T12:00:00Z');
    const recoveryShot = createTestShot(new Date('2026-02-24T12:01:00Z'), 1);
    const ordinaryShot = createTestShot(new Date('2026-02-24T12:02:00Z'), 2);
    const awaitingCapture = createTestShot(new Date('2026-02-24T12:03:00Z'), 3, {
      runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      iteration: 2,
    });
    vi.mocked(sessionRepository.findById).mockResolvedValue(
      createMockSession([recoveryShot, ordinaryShot, awaitingCapture]) as unknown as NonNullable<
        Awaited<ReturnType<ISessionRepository['findById']>>
      >,
    );
    const publisher = createRetainPublisher({
      shotOwnedElsewhere: (shotId) => shotId === recoveryShot.id,
    });
    await disconnectAt(disconnectTime, publisher);

    await publisher.republish();

    const shotPublishes = vi
      .mocked(mqttClient.publish)
      .mock.calls.filter((call) => (call[0] as string).includes('/shot'));
    expect(shotPublishes).toHaveLength(1);
    expect(JSON.parse(shotPublishes[0]![1] as string).shotId).toBe(ordinaryShot.id);
    expect(JSON.parse(shotPublishes[0]![1] as string).shotNumberInSeries).toBe(2);
  });

  it('should send shots in timestamp ascending order', async () => {
    await disconnectAt(new Date('2026-02-24T12:00:00Z'));
    const laterShot = createTestShot(new Date('2026-02-24T12:05:00Z'), 1);
    const earlierShot = createTestShot(new Date('2026-02-24T12:01:00Z'), 2);
    // Shots added in reverse order
    const session = createMockSession([laterShot, earlierShot]);

    (sessionRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue(session);

    await retainPublisher.republish();

    const publishCalls = mqttClient.publish.mock.calls;
    const shotPublishes = publishCalls.filter((call: unknown[]) => (call[0] as string).includes('/shot'));

    expect(shotPublishes).toHaveLength(2);
    const p1 = JSON.parse(shotPublishes[0]![1] as string);
    const p2 = JSON.parse(shotPublishes[1]![1] as string);

    // Earlier shot should come first
    expect(new Date(p1.timestamp).getTime()).toBeLessThan(new Date(p2.timestamp).getTime());
  });

  it('should publish competition state twice (before and after replay) as completion signal', async () => {
    await disconnectAt(new Date('2026-02-24T12:00:00Z'));
    const shot = createTestShot(new Date('2026-02-24T12:01:00Z'), 1);
    const session = createMockSession([shot]);

    (sessionRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue(session);

    await retainPublisher.republish();

    // publishCurrentState called twice: once before replay, once after as completion signal
    expect(competitionStatePublisher.publishCurrentState).toHaveBeenCalledTimes(2);
  });

  it('should not replay when no active competition', async () => {
    await disconnectAt(new Date());
    (competitionRepository.findActive as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    await retainPublisher.republish();

    expect(hardwarePublisher.publishState).toHaveBeenCalled();
    expect(competitionStatePublisher.publishCurrentState).not.toHaveBeenCalled();
    expect(mqttClient.publish).not.toHaveBeenCalled();
  });

  it('should not replay when no session found', async () => {
    await disconnectAt(new Date());
    (sessionRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    await retainPublisher.republish();

    // State publishers called but no shot publish
    expect(hardwarePublisher.publishState).toHaveBeenCalled();
    expect(competitionStatePublisher.publishCurrentState).toHaveBeenCalled();
    const shotPublishes = mqttClient.publish.mock.calls.filter((call: unknown[]) =>
      (call[0] as string).includes('/shot'),
    );
    expect(shotPublishes).toHaveLength(0);
  });

  it.each(['mqtt://first', 'mqtt://other'])(
    'discards the startup backlog when disconnecting before restoration and reconnecting to %s',
    async (brokerUrl) => {
      let ready = false;
      const publisher = createRetainPublisher({ canPublishCompetition: () => ready });
      const laneId = laneIdentity.laneId();
      vi.mocked(sessionRepository.findById).mockResolvedValue(
        createMockSession([createTestShot(new Date(1000), 1)]) as never,
      );
      publisher.registerCallbacks(true, { brokerUrl: 'mqtt://first', laneId });
      await publisher.republish();
      await publisher.recordManualDisconnect();
      expect(competitionRepository.findActive).not.toHaveBeenCalled();

      ready = true;
      publisher.registerCallbacks(true, { brokerUrl, laneId });
      await publisher.republish();
      expect(mqttClient.publish).not.toHaveBeenCalled();
      expect(scorePublisher.publishCurrentScore).toHaveBeenCalledOnce();
      expect(assignmentPublisher.publishCurrentAssignment).toHaveBeenCalledWith(mockCompetition.id);
    },
  );

  it.each(['lane', 'ready', 'lookup'] as const)(
    'stops a retained publication after a broker switch during %s',
    async (step) => {
      const original = { brokerUrl: 'mqtt://original', laneId: laneIdentity.laneId() };
      const replace = async () => {
        await publisher.recordManualDisconnect();
        publisher.registerCallbacks(true, { ...original, brokerUrl: 'mqtt://other' });
      };
      const publish = vi.fn(async () => {});
      const publisher = createRetainPublisher({
        retainedTopics: [
          ...(step === 'lookup' ? [] : [{ scope: step, publish: replace }]),
          { scope: 'competition', publish, clear: vi.fn() },
        ],
      });
      publisher.registerCallbacks(true, original);
      if (step === 'lookup') {
        vi.mocked(competitionRepository.findActive).mockImplementationOnce(async () => {
          await replace();
          return mockCompetition;
        });
      }
      await publisher.republish();
      expect(publish).not.toHaveBeenCalled();
      expect(competitionStatePublisher.publishCurrentState).not.toHaveBeenCalled();
    },
  );

  it('disconnects without replaying an unverified backlog when the competition lookup fails', async () => {
    const destination = { brokerUrl: 'mqtt://original:1883', laneId: laneIdentity.laneId() };
    retainPublisher.registerCallbacks(false, destination);
    await disconnectAt(new Date('2026-02-24T12:00:00Z'));
    vi.mocked(competitionRepository.findActive).mockRejectedValueOnce(new Error('Storage unavailable'));

    await expect(retainPublisher.recordManualDisconnect()).resolves.toBeUndefined();
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.any(String), 'mqtt', { error: 'Storage unavailable' });

    retainPublisher.registerCallbacks(true, destination);
    await retainPublisher.republish();
    expect(sessionRepository.findById).not.toHaveBeenCalled();
    expect(mqttClient.publish).not.toHaveBeenCalled();
  });

  it.each([
    ['mqtt://original:1883', 1],
    ['mqtt://another:1883', 0],
  ] as const)('keeps a failed replay on its original broker after manual disconnect (%s)', async (brokerUrl, count) => {
    const original = { brokerUrl: 'mqtt://original:1883', laneId: laneIdentity.laneId() };
    retainPublisher.registerCallbacks(false, original);
    await disconnectAt(new Date('2026-02-24T12:00:00Z'));
    const shot = createTestShot(new Date('2026-02-24T12:01:00Z'), 1);
    vi.mocked(sessionRepository.findById).mockResolvedValue(createMockSession([shot]) as never);
    mqttClient.publish.mockRejectedValueOnce(new Error('replay failed'));
    await expect(retainPublisher.republish()).rejects.toThrow('replay failed');
    await retainPublisher.recordManualDisconnect();
    mqttClient.publish.mockClear();
    retainPublisher.registerCallbacks(true, { ...original, brokerUrl });
    await retainPublisher.republish();
    expect(mqttClient.publish).toHaveBeenCalledTimes(count);
  });

  it.each(['score', 'session'])(
    'does not finish an in-flight replay on a new broker after waiting for %s',
    async (step) => {
      const original = { brokerUrl: 'mqtt://original:1883', laneId: laneIdentity.laneId() };
      retainPublisher.registerCallbacks(false, original);
      await disconnectAt(new Date('2026-02-24T12:00:00Z'));
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const shot = createTestShot(new Date('2026-02-24T12:01:00Z'), 1);
      vi.mocked(sessionRepository.findById).mockImplementation(async () => {
        if (step === 'session') await pending;
        return createMockSession([shot]) as never;
      });
      if (step === 'score') vi.mocked(scorePublisher.publishCurrentScore).mockReturnValueOnce(pending);
      const replaying = retainPublisher.republish();
      const waiting = step === 'score' ? scorePublisher.publishCurrentScore : sessionRepository.findById;
      await vi.waitFor(() => expect(waiting).toHaveBeenCalledOnce());
      await retainPublisher.recordManualDisconnect();
      retainPublisher.registerCallbacks(true, { ...original, brokerUrl: 'mqtt://another:1883' });
      await retainPublisher.republish();
      release();
      await replaying;
      expect(mqttClient.publish).not.toHaveBeenCalled();
    },
  );

  it('retries a failed backlog from the original disconnect and clears it only on success', async () => {
    await disconnectAt(new Date('2026-02-24T12:00:00Z'));
    const shot = createTestShot(new Date('2026-02-24T12:01:00Z'), 1);
    vi.mocked(sessionRepository.findById).mockResolvedValue(createMockSession([shot]) as never);
    mqttClient.publish.mockRejectedValueOnce(new Error('replay failed'));
    await expect(retainPublisher.republish()).rejects.toThrow('replay failed');
    mqttClient.emitDisconnect();
    mqttClient.emitConnect();
    await flushPromises();
    expect(mqttClient.publish).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mqttClient.publish.mock.lastCall![1])).toMatchObject({ shotId: shot.id, isReplay: true });
    await retainPublisher.republish();
    expect(mqttClient.publish).toHaveBeenCalledTimes(2);
  });

  it('republishes on the first observed reconnect if already connected at registration', async () => {
    const publisher = createRetainPublisher();
    publisher.registerCallbacks(true);
    mqttClient.emitConnect();
    await flushPromises();
    expect(hardwarePublisher.publishState).toHaveBeenCalledOnce();
    expect(assignmentPublisher.publishCurrentAssignment).toHaveBeenCalledWith(mockCompetition.id);
  });

  it('republishes the retained topics by scope and clears only the competition topics, in list order', async () => {
    const calls: string[] = [];
    const record = (name: string) =>
      vi.fn(async (...args: unknown[]) => {
        calls.push([name, ...args].join(' '));
      });
    let ready = false;
    const publisher = new RetainPublisher({
      mqttClient,
      laneIdentity,
      competitionRepository,
      sessionRepository,
      hardwarePublisher,
      retainedTopics: [
        { scope: 'competition', publish: record('state'), clear: record('clear state') },
        { scope: 'ready', publish: record('signal') },
        { scope: 'assignment', publish: record('assignment'), clear: record('clear assignment') },
        { scope: 'lane', publish: record('safety') },
        {
          scope: 'competition',
          publish: record('timed target'),
          publishOnConnect: record('latest timed target'),
          clear: record('clear timed target'),
        },
      ],
      competitionStatePublisher: { publishCurrentState: record('replay complete') },
      shotOwnedElsewhere: () => false,
      canPublishCompetition: () => ready,
    });

    await publisher.republish();
    expect(calls).toEqual(['safety']);

    calls.length = 0;
    ready = true;
    await publisher.republish();
    expect(calls).toEqual([
      'safety',
      'signal',
      'state comp-uuid',
      'timed target comp-uuid',
      'assignment comp-uuid',
      'replay complete',
    ]);

    calls.length = 0;
    await publisher.clearCompetitionTopics('competition-id', 'lane-id');
    expect(calls).toEqual([
      'clear state competition-id lane-id',
      'clear assignment competition-id lane-id',
      'clear timed target competition-id lane-id',
    ]);
  });

  it('clears all lane-owned retained topics when leaving', async () => {
    const eventBus = new TypedEventBus();
    const assignments = new LaneAssignments(new StoredLaneAssignment(storage), async () => null);
    vi.spyOn(assignments, 'clearStored');
    retainPublisher = createRetainPublisher({
      competitionStatePublisher: new LaneCompetitionStatePublisher(
        mqttClient,
        eventBus,
        laneIdentity,
        competitionRepository,
      ),
      scorePublisher: new LaneScorePublisher(
        mqttClient,
        eventBus,
        laneIdentity,
        competitionRepository,
        sessionRepository,
        assignments,
      ),
      assignmentPublisher: new LaneAssignmentPublisher(mqttClient, assignments, { laneId: () => 'lane-id' }),
      timedTargetStatePublisher: new TimedTargetStatePublisher(
        mqttClient,
        eventBus,
        laneIdentity,
        {} as unknown as ITimedTargetControl,
      ),
      qualificationRecoveryStatePublisher: new QualificationRecoveryStatePublisher(
        mqttClient,
        eventBus,
        laneIdentity,
        {} as unknown as IQualificationRecoveryControl,
      ),
    });
    await retainPublisher.clearCompetitionTopics('competition-id', 'lane-id');

    expect(mqttClient.publish).toHaveBeenCalledTimes(5);
    for (const topic of laneRetainedCompetitionTopics('competition-id', 'lane-id')) {
      expect(mqttClient.publish).toHaveBeenCalledWith(topic, '', { qos: 1, retain: true });
    }
    expect(assignments.clearStored).not.toHaveBeenCalled();
  });

  it('clears the timed target topic after a state that the leave queued before it', async () => {
    const eventBus = new TypedEventBus();
    const laneId = '11111111-1111-4111-8111-111111111111';
    const timedTargetStatePublisher = new TimedTargetStatePublisher(mqttClient, eventBus, { laneId: () => laneId }, {
      enforcementMode: 'REQUIRED',
      getState: vi.fn().mockReturnValue(null),
    } as unknown as ITimedTargetControl);
    retainPublisher = createRetainPublisher({ timedTargetStatePublisher });
    const cancelled: TimedTargetState = {
      sequenceId: '33333333-3333-4333-8333-333333333333',
      competitionId: '22222222-2222-4222-8222-222222222222',
      programId: 'P25_MATCH_RAPID_3_7',
      programLabel: 'Rapid-fire competition series',
      purpose: 'MATCH',
      stageIndex: 2,
      seriesIndex: 0,
      targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026',
      ruleReference: '6.4.12(c), 6.4.13, 8.7.6.4(i)',
      phase: 'CANCELLED',
      signal: 'RED',
      shotWindowOpen: false,
      exposureIndex: null,
      exposureCount: 5,
      acceptedShotsInExposure: 0,
      loadAt: new Date('2026-09-03T00:00:00.000Z'),
      attentionAt: new Date('2026-09-03T00:01:00.000Z'),
      completesAt: new Date('2026-09-03T00:01:50.700Z'),
      nextLoadAllowedAt: new Date('2026-09-03T00:02:50.700Z'),
      nextTransitionAt: null,
      terminalReason: 'Lane left the competition',
    };
    // Leaving cancels the timed target first; its retained state is queued synchronously by the event.
    eventBus.emit({
      type: 'TimedTargetSequenceChanged',
      timestamp: Date.now(),
      aggregateId: cancelled.competitionId,
      state: cancelled,
    });
    await retainPublisher.clearCompetitionTopics(cancelled.competitionId, laneId);
    await flushPromises();

    const topic = `saika/competition/${cancelled.competitionId}/lane/${laneId}/timed-target/state`;
    const payloads = vi
      .mocked(mqttClient.publish)
      .mock.calls.filter((call) => call[0] === topic)
      .map((call) => call[1]);
    expect(payloads).toHaveLength(2);
    expect(JSON.parse(payloads[0]!)).toMatchObject({ phase: 'CANCELLED', exposureIndex: null, shotWindowOpen: false });
    expect(payloads[1]).toBe('');
  });
});
