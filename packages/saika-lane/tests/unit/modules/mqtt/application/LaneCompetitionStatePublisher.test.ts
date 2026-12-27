// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createShotRecordedHandler } from '@/main/modules/competition/application/CompetitionEventHandlers';
import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { BR60S } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { LaneCompetitionStatePublisher } from '@/main/modules/mqtt/application/LaneCompetitionStatePublisher';
import { Mode } from '@/main/modules/session/domain/Mode';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { ShotRecordedEvent } from '@/main/shared-infra/events/coreEvents';
import { TypedEventBus, type IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import {
  createMockCompetitionRepository,
  createMockEventBus,
  createMockMqttClient,
} from '../../../../helpers/mockDependencies';

// ── mock logger ────────────────────────────────────────────────
const mockLogger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => mockLogger,
}));

function createMockCompetition(currentStageIndex = 1): CompetitionState {
  return {
    id: 'comp-uuid-456',
    sessionId: 'session-uuid-789',
    phase: 'ACTIVE',
    currentStageIndex,
    currentSeriesIndex: 0,
    seriesShotCount: 3,
    config: {
      name: 'Qualification',
      shotsPerSeries: 10,
      acc: 'DECIMAL',
      stages: [
        {
          name: 'Sighting',
          scored: false,
          series: [{ maxShots: 0 }],
        },
        {
          name: '1st Stage',
          scored: true,
          series: [{ maxShots: 10 }, { maxShots: 10 }, { maxShots: 10 }],
        },
      ],
    },
    timer: { totalSeconds: 0, remainingSeconds: 0, isRunning: false },
    startedAt: Date.now(),
    finishedAt: null,
  } as unknown as CompetitionState;
}

describe('LaneCompetitionStatePublisher', () => {
  let mqttClient: ReturnType<typeof createMockMqttClient>;
  let eventBus: IEventBus;
  let laneIdentity: Pick<LaneIdentity, 'laneId'>;
  let competitionRepository: ICompetitionRepository;
  let publisher: LaneCompetitionStatePublisher;
  const mockCompetition = createMockCompetition();

  beforeEach(() => {
    vi.clearAllMocks();
    mqttClient = createMockMqttClient();
    eventBus = createMockEventBus();
    laneIdentity = { laneId: () => 'lane-uuid-123' };
    competitionRepository = createMockCompetitionRepository('unconfigured');
    vi.mocked(competitionRepository.findById).mockResolvedValue(mockCompetition);
    vi.mocked(competitionRepository.findActive).mockResolvedValue(mockCompetition);
    publisher = new LaneCompetitionStatePublisher(mqttClient, eventBus, laneIdentity, competitionRepository);
  });

  it('should subscribe to relevant events', () => {
    expect(eventBus.on).toHaveBeenCalledWith('PhaseChanged', expect.any(Function));
    expect(eventBus.on).toHaveBeenCalledWith('StageAdvanced', expect.any(Function));
    expect(eventBus.on).toHaveBeenCalledWith('SeriesCompleted', expect.any(Function));
    expect(eventBus.on).toHaveBeenCalledWith('CompetitionStarted', expect.any(Function));
    expect(eventBus.on).toHaveBeenCalledWith('CompetitionFinished', expect.any(Function));
  });

  it('should publish state on PhaseChanged event', async () => {
    (eventBus as { emit: Function }).emit({
      type: 'PhaseChanged',
      timestamp: Date.now(),
      aggregateId: 'comp-uuid-456',
      previousPhase: 'IDLE',
      newPhase: 'ACTIVE',
      stageIndex: 1,
      seriesIndex: 0,
      stageName: '1st Stage',
    });

    // Wait for async handler
    await vi.waitFor(() => {
      expect(mqttClient.publish).toHaveBeenCalled();
    });

    expect(mqttClient.publish).toHaveBeenCalledWith(
      'saika/competition/comp-uuid-456/lane/lane-uuid-123/state',
      expect.any(String),
      { qos: 1, retain: true },
    );
  });

  it('should include correct payload structure', async () => {
    (eventBus as { emit: Function }).emit({
      type: 'PhaseChanged',
      timestamp: Date.now(),
      aggregateId: 'comp-uuid-456',
      previousPhase: 'IDLE',
      newPhase: 'ACTIVE',
      stageIndex: 1,
      seriesIndex: 0,
      stageName: '1st Stage',
    });

    await vi.waitFor(() => {
      expect(mqttClient.publish).toHaveBeenCalled();
    });

    const payload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);

    expect(payload.competitionId).toBe('comp-uuid-456');
    expect(payload.laneId).toBe('lane-uuid-123');
    expect(payload.sessionId).toBe('session-uuid-789');
    expect(payload.phase).toBe('MATCH');
    expect(payload.currentStage).toMatchObject({
      index: 1,
      name: '1st Stage',
      scored: true,
      totalSeries: 3,
    });
    expect(payload.currentSeries).toMatchObject({
      index: 0,
      shotsRecorded: 3,
      maxShots: 10,
    });
    expect(payload.awaitingSeriesStart).toBe(false);
    expect(payload.publishedAt).toBeDefined();
  });

  it('marks a persisted series transition that is still waiting to start', async () => {
    (competitionRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockCompetition,
      phase: 'SERIES_ENTERED',
    });

    (eventBus as { emit: Function }).emit({
      type: 'PhaseChanged',
      timestamp: Date.now(),
      aggregateId: 'comp-uuid-456',
      previousPhase: 'SERIES_COMPLETE',
      newPhase: 'SERIES_ENTERED',
      stageIndex: 1,
      seriesIndex: 0,
      stageName: '1st Stage',
    });

    await vi.waitFor(() => {
      expect(mqttClient.publish).toHaveBeenCalled();
    });

    const payload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);
    expect(payload.awaitingSeriesStart).toBe(true);
  });

  it('should not publish when mqtt client is not connected', async () => {
    (mqttClient.isConnected as ReturnType<typeof vi.fn>).mockReturnValue(false);

    (eventBus as { emit: Function }).emit({
      type: 'PhaseChanged',
      timestamp: Date.now(),
      aggregateId: 'comp-uuid-456',
      previousPhase: 'IDLE',
      newPhase: 'ACTIVE',
      stageIndex: 1,
      seriesIndex: 0,
      stageName: '1st Stage',
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(mqttClient.publish).not.toHaveBeenCalled();
  });

  it('should not publish when the event competition no longer exists', async () => {
    (competitionRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    (eventBus as { emit: Function }).emit({
      type: 'CompetitionStarted',
      timestamp: Date.now(),
      aggregateId: 'comp-uuid-456',
      competitionTypeId: 'BR60S',
      sessionId: 'session-uuid-789',
      config: {},
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(mqttClient.publish).not.toHaveBeenCalled();
  });

  it('should publish on CompetitionFinished event', async () => {
    const finishedCompetition = {
      ...mockCompetition,
      phase: 'FINISHED' as const,
    };
    (competitionRepository.findActive as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (competitionRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue(finishedCompetition);

    (eventBus as { emit: Function }).emit({
      type: 'CompetitionFinished',
      timestamp: Date.now(),
      aggregateId: 'comp-uuid-456',
      sessionId: 'session-uuid-789',
    });

    await vi.waitFor(() => {
      expect(mqttClient.publish).toHaveBeenCalled();
    });

    const payload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);
    expect(payload.phase).toBe('FINISHED');
    expect(competitionRepository.findById).toHaveBeenCalledWith('comp-uuid-456');
  });

  it('keeps the queued state and its clear on the original client during a competition read', async () => {
    vi.mocked(competitionRepository.findById).mockImplementationOnce(async () => {
      mqttClient.connectionScope = Symbol();
      return mockCompetition;
    });
    const sending = publisher.publishCurrentState(mockCompetition.id, 'finish');
    const clearing = publisher.clear(mockCompetition.id, laneIdentity.laneId());
    await Promise.all([
      expect(sending).rejects.toThrow('MQTT connection changed'),
      expect(clearing).rejects.toThrow('MQTT connection changed'),
    ]);
    expect(mqttClient.publish).not.toHaveBeenCalled();
    await publisher.publishCurrentState();
    expect(mqttClient.publish).toHaveBeenCalledOnce();
  });

  it('does not suppress a new client event queued behind a previous client event', async () => {
    const update = () =>
      (eventBus as { emit: Function }).emit({ type: 'PhaseChanged', aggregateId: mockCompetition.id });
    update();
    mqttClient.connectionScope = Symbol();
    update();
    await vi.waitFor(() => expect(mqttClient.publish).toHaveBeenCalledOnce());
  });

  it('reports direct retained state publication failures to command callers', async () => {
    vi.mocked(mqttClient.publish).mockRejectedValueOnce(new Error('broker unavailable'));

    await expect(publisher.publishCurrentState('comp-uuid-456')).rejects.toThrow('broker unavailable');
  });

  it.each(['offline', 'missing competition', 'missing stage', 'disconnect during competition read'])(
    'rejects an unpublished final state and permits retry after %s',
    async (reason) => {
      const commandId = 'c3333333-3333-4333-a333-333333333333';
      const send = () => publisher.publishCurrentState(mockCompetition.id, commandId);
      if (reason === 'offline') vi.mocked(mqttClient.isConnected).mockReturnValueOnce(false);
      if (reason === 'missing competition') vi.mocked(competitionRepository.findById).mockResolvedValueOnce(null);
      if (reason === 'missing stage')
        vi.mocked(competitionRepository.findById).mockResolvedValueOnce(createMockCompetition(2));
      if (reason === 'disconnect during competition read')
        vi.mocked(competitionRepository.findById).mockImplementationOnce(async () => {
          vi.mocked(mqttClient.isConnected).mockReturnValue(false);
          return mockCompetition;
        });
      await expect(send()).rejects.toThrow('Final competition state snapshot');
      expect(mqttClient.publish).not.toHaveBeenCalled();
      vi.mocked(mqttClient.isConnected).mockReturnValue(true);
      await send();
      expect(mqttClient.publish).toHaveBeenCalledOnce();
    },
  );

  it('tags a final state snapshot with the finish command ID', async () => {
    const commandId = 'c3333333-3333-4333-a333-333333333333';

    await publisher.publishCurrentState('comp-uuid-456', commandId);

    const payload = JSON.parse(vi.mocked(mqttClient.publish).mock.calls[0]![1] as string) as Record<string, unknown>;
    expect(payload.finalSnapshotCommandId).toBe(commandId);
  });

  it('serializes retained state publications', async () => {
    let resolveFirst!: () => void;
    vi.mocked(mqttClient.publish).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveFirst = resolve;
      }),
    );

    const first = publisher.publishCurrentState('comp-uuid-456');
    const second = publisher.publishCurrentState('comp-uuid-456');
    await vi.waitFor(() => {
      expect(mqttClient.publish).toHaveBeenCalledTimes(1);
    });

    resolveFirst();
    await Promise.all([first, second]);

    expect(mqttClient.publish).toHaveBeenCalledTimes(2);
  });

  it.each(['sighting', 'match', 'last match shot'] as const)(
    'publishes %s progress after the shot counter finishes saving',
    async (mode) => {
      let stored = CompetitionState.create('comp-uuid-456', 'session-uuid-789', BR60S.config).startStage();
      if (mode !== 'sighting') stored = stored.expireTimer().advanceToNextStage().startNextSeries();
      if (mode === 'last match shot') for (let index = 0; index < 9; index++) stored = stored.recordShotInSeries();
      const previousCount = stored.seriesShotCount;
      vi.mocked(competitionRepository.findActive).mockImplementation(async () => stored);
      vi.mocked(competitionRepository.findById).mockImplementation(async () => stored);
      let finishSave!: () => void;
      vi.mocked(competitionRepository.save).mockImplementation(
        (next) =>
          new Promise<void>((resolve) => {
            finishSave = () => {
              stored = next;
              resolve();
            };
          }),
      );
      const events = new TypedEventBus();
      events.on('ShotRecorded', createShotRecordedHandler({ competitionRepository, eventBus: events }));
      new LaneCompetitionStatePublisher(mqttClient, events, { laneId: () => 'lane-uuid-123' }, competitionRepository);

      events.emit({
        type: 'ShotRecorded',
        timestamp: Date.now(),
        aggregateId: stored.sessionId,
        shot: { mode: mode === 'sighting' ? Mode.sighting() : Mode.match() },
        scoringMode: 'DECIMAL',
      } as ShotRecordedEvent);

      // Event handlers and publication microtasks can run while persistence remains blocked.
      await vi.waitFor(() => expect(competitionRepository.save).toHaveBeenCalledOnce());
      expect(stored.seriesShotCount).toBe(previousCount);
      expect(competitionRepository.findById).not.toHaveBeenCalled();
      expect(mqttClient.publish).not.toHaveBeenCalled();

      finishSave();
      await vi.waitFor(() => expect(mqttClient.publish).toHaveBeenCalledOnce());
      const [topic, message, options] = vi.mocked(mqttClient.publish).mock.calls[0]!;
      expect(topic).toBe('saika/competition/comp-uuid-456/lane/lane-uuid-123/state');
      expect(options).toEqual({ qos: 1, retain: true });
      expect(JSON.parse(message as string)).toMatchObject({
        sessionId: stored.sessionId,
        phase: mode === 'sighting' ? 'SIGHTING' : mode === 'match' ? 'MATCH' : 'SERIES_COMPLETE',
        currentStage: { index: mode === 'sighting' ? 0 : 1, scored: mode !== 'sighting' },
        currentSeries: { index: 0, shotsRecorded: previousCount + 1 },
      });
    },
  );
});
