// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { CompetitionShotPublisher } from '@/main/modules/mqtt/application/CompetitionShotPublisher';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Shot } from '@/main/modules/session/domain/Shot';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { ShotRecordedEvent } from '@/main/shared-infra/events/coreEvents';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { flushPromises } from '../../../../helpers/flushPromises';
import {
  createMockCompetitionRepository,
  createMockSessionRepository,
  createMockEventBus,
  createMockMqttClient,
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

function createMatchShot(): Shot {
  return Shot.create({
    impactPoint: new ImpactPoint(2.5, -1.3),
    score: new Score(102),
    mode: Mode.match(),
    timestamp: new Date('2026-02-24T12:00:00Z'),
    shotNumber: 5,
    seriesNumber: 3,
    competitionContext: { competitionId: 'comp-uuid', stageIndex: 1, seriesIndex: 2 },
    innerTen: false,
    deviceScore: new Score(100),
    calculatedScore: new Score(103),
    receivedAt: new Date('2026-02-24T12:00:00.040Z'),
    sourceObservationId: '11111111-1111-4111-8111-111111111111',
    targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
    scoringGaugeProfileId: 'ISSF_CENTER_FIRE_9_65_2026',
  });
}

function createSightingShot(shootOff?: { runId: string; iteration: number }): Shot {
  return Shot.create({
    impactPoint: new ImpactPoint(0.5, 0.5),
    score: new Score(90),
    mode: Mode.sighting(),
    timestamp: new Date('2026-02-24T12:00:00Z'),
    shotNumber: 1,
    seriesNumber: 0,
    competitionContext: {
      competitionId: 'comp-uuid',
      stageIndex: 0,
      seriesIndex: 0,
      ...(shootOff ? { shootOff } : {}),
    },
    innerTen: false,
  });
}

describe('CompetitionShotPublisher', () => {
  let mqttClient: ReturnType<typeof createMockMqttClient>;
  let eventBus: IEventBus;
  let laneIdentity: Pick<LaneIdentity, 'laneId'>;
  let competitionRepository: ICompetitionRepository;
  let sessionRepository: ISessionRepository;
  let ownedElsewhere: Set<string>;

  beforeEach(() => {
    vi.clearAllMocks();
    mqttClient = createMockMqttClient();
    eventBus = createMockEventBus();
    laneIdentity = { laneId: () => 'lane-uuid' };
    competitionRepository = createMockCompetitionRepository('unconfigured');
    vi.mocked(competitionRepository.findActive).mockResolvedValue(mockCompetition);
    sessionRepository = {
      ...createMockSessionRepository(),
      findById: vi.fn(
        async () => ({ allShots: [(vi.mocked(eventBus.emit).mock.lastCall![0] as ShotRecordedEvent).shot] }) as never,
      ),
    };
    ownedElsewhere = new Set();
    new CompetitionShotPublisher(
      mqttClient,
      eventBus,
      laneIdentity,
      competitionRepository,
      sessionRepository,
      (shotId) => ownedElsewhere.has(shotId),
    );
  });

  it('should subscribe to ShotRecorded events', () => {
    expect(eventBus.on).toHaveBeenCalledWith('ShotRecorded', expect.any(Function));
  });

  it('should publish shot with competition context', async () => {
    const shot = createMatchShot();
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot,
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    await vi.waitFor(() => {
      expect(mqttClient.publish).toHaveBeenCalled();
    });

    expect(mqttClient.publish).toHaveBeenCalledWith(
      'saika/competition/comp-uuid/lane/lane-uuid/shot',
      expect.any(String),
      { qos: 1, retain: false },
    );
  });

  it.each(['client', 'lane'])('does not send a live shot if the %s changes during the session read', async (change) => {
    const shot = createMatchShot();
    vi.mocked(sessionRepository.findById).mockImplementationOnce(async () => {
      if (change === 'client') mqttClient.connectionScope = Symbol();
      else laneIdentity.laneId = () => 'replacement-lane';
      return { allShots: [shot] } as never;
    });
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot,
      scoringMode: 'DECIMAL',
    };
    eventBus.emit(event);
    await flushPromises();
    expect(sessionRepository.findById).toHaveBeenCalledOnce();
    expect(mqttClient.publish).not.toHaveBeenCalled();
    eventBus.emit({ ...event, shot: createMatchShot() });
    await flushPromises();
    expect(mqttClient.publish).toHaveBeenCalledOnce();
  });

  it('leaves an isolated acquisition to its owning publisher', async () => {
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot: createSightingShot(),
      scoringMode: 'DECIMAL',
      acquisitionContext: {
        shotDisposition: 'ISOLATED',
        owner: 'qualification-recovery',
        referenceId: 'recovery-run-1',
      },
    };

    (eventBus as { emit: Function }).emit(event);
    await Promise.resolve();

    expect(competitionRepository.findActive).not.toHaveBeenCalled();
    expect(mqttClient.publish).not.toHaveBeenCalled();
  });

  it('should include correct payload fields', async () => {
    const shot = createMatchShot();
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot,
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    await vi.waitFor(() => {
      expect(mqttClient.publish).toHaveBeenCalled();
    });

    const payload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);

    expect(payload.laneId).toBe('lane-uuid');
    expect(payload.shotId).toBe(shot.id);
    expect(payload.x).toBe(2.5);
    expect(payload.y).toBe(-1.3);
    expect(payload.rawScoreX10).toBe(102);
    expect(payload.deviceScoreX10).toBe(100);
    expect(payload.calculatedScoreX10).toBe(103);
    expect(payload.effectiveScoreX10).toBe(102);
    expect(payload.receivedAt).toBe('2026-02-24T12:00:00.040Z');
    expect(payload.observationId).toBe('11111111-1111-4111-8111-111111111111');
    expect(payload.targetProfileId).toBe('ISSF_PISTOL_25M_PRECISION_2026');
    expect(payload.scoringGaugeProfileId).toBe('ISSF_CENTER_FIRE_9_65_2026');
    expect(payload.innerTen).toBe(false);
    expect(payload.mode).toBe('MATCH');
    expect(payload.competitionId).toBe('comp-uuid');
    expect(payload.sessionId).toBe('session-uuid');
    expect(payload.stageIndex).toBe(1);
    expect(payload.scored).toBe(true);
    expect(payload.seriesIndex).toBe(2);
    expect(payload.shotNumberInSeries).toBe(1);
    expect(payload.isRecorded).toBe(true);
    expect(payload.isReplay).toBe(false);
    expect(payload.publishedAt).toBeDefined();
  });

  it('derives shotNumberInSeries from persisted history', async () => {
    const earlier = Shot.create({
      impactPoint: null,
      score: new Score(100),
      mode: Mode.match(),
      timestamp: new Date('2026-02-24T11:59:59Z'),
      shotNumber: 4,
      seriesNumber: 3,
      competitionContext: { competitionId: 'comp-uuid', stageIndex: 1, seriesIndex: 2 },
      innerTen: false,
    });
    const shot = createMatchShot();
    vi.mocked(sessionRepository.findById).mockResolvedValue({ allShots: [earlier, shot] } as never);

    (eventBus as { emit: Function }).emit({
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot,
      scoringMode: 'DECIMAL',
    } satisfies ShotRecordedEvent);

    await vi.waitFor(() => expect(mqttClient.publish).toHaveBeenCalled());
    const payload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);
    expect(payload.seriesIndex).toBe(2);
    expect(payload.shotNumberInSeries).toBe(2);
  });

  it('should set isRecorded=false for SIGHTING shots in match stage', async () => {
    const shot = createSightingShot();
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot,
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    await vi.waitFor(() => {
      expect(mqttClient.publish).toHaveBeenCalled();
    });

    const payload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);
    expect(payload.isRecorded).toBe(false);
    expect(payload.mode).toBe('SIGHTING');
  });

  it.each(['outbox', 'admission'])('leaves shots attributed by %s to the dedicated publisher', async (owner) => {
    const shot = createSightingShot(
      owner === 'admission' ? { runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', iteration: 2 } : undefined,
    );
    if (owner === 'outbox') ownedElsewhere.add(shot.id);

    (eventBus as { emit: Function }).emit({
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot,
      scoringMode: 'DECIMAL',
    } satisfies ShotRecordedEvent);

    await new Promise((resolve) => setImmediate(resolve));
    expect(mqttClient.publish).not.toHaveBeenCalled();
    expect(sessionRepository.findById).not.toHaveBeenCalled();
  });

  it('should set isRecorded=false for MATCH shots in preparation stage', async () => {
    const prepCompetition = {
      ...mockCompetition,
      currentStageIndex: 0,
    };
    (competitionRepository.findActive as ReturnType<typeof vi.fn>).mockResolvedValue(prepCompetition);

    const shot = Shot.reconstruct({
      ...createMatchShot(),
      competitionContext: { competitionId: 'comp-uuid', stageIndex: 0, seriesIndex: 0 },
    });
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot,
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    await vi.waitFor(() => {
      expect(mqttClient.publish).toHaveBeenCalled();
    });

    const payload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);
    expect(payload.isRecorded).toBe(false);
    expect(payload.scored).toBe(false);
  });

  it('should not publish when mqtt client is not connected', async () => {
    (mqttClient.isConnected as ReturnType<typeof vi.fn>).mockReturnValue(false);

    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot: createMatchShot(),
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    await new Promise((r) => setTimeout(r, 10));
    expect(mqttClient.publish).not.toHaveBeenCalled();
  });

  it('should not publish when no active competition', async () => {
    (competitionRepository.findActive as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot: createMatchShot(),
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    await new Promise((r) => setTimeout(r, 10));
    expect(mqttClient.publish).not.toHaveBeenCalled();
  });

  it('should log error when publish fails', async () => {
    vi.useFakeTimers();
    (mqttClient.publish as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('publish error'));

    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-uuid',
      shot: createMatchShot(),
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    await vi.advanceTimersByTimeAsync(10);

    expect(mockLogger.error).toHaveBeenCalledWith(
      '[CompetitionShotPublisher] Failed to publish shot',
      'mqtt',
      expect.objectContaining({ error: 'publish error' }),
    );
    vi.useRealTimers();
  });
});
