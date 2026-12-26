// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RawShotPublisher } from '@/main/modules/mqtt/application/RawShotPublisher';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Shot } from '@/main/modules/session/domain/Shot';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { ShotRecordedEvent } from '@/main/shared-infra/events/coreEvents';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { createMockEventBus, createMockMqttClient } from '../../../../helpers/mockDependencies';

// ── mock logger ────────────────────────────────────────────────
const mockLogger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => mockLogger,
}));

function createTestShot(
  overrides?: Partial<{
    x: number | null;
    y: number | null;
    score: number;
    deviceScore: number;
    calculatedScore: number;
    mode: 'SIGHTING' | 'MATCH';
    innerTen: boolean;
    receivedAt: Date;
    observationId: string;
    targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026';
    scoringGaugeProfileId: 'ISSF_CENTER_FIRE_9_65_2026';
  }>,
): Shot {
  const x = overrides && 'x' in overrides ? overrides.x : 1.5;
  const y = overrides && 'y' in overrides ? overrides.y : -2.3;
  const score = overrides?.score ?? 105;
  const mode = overrides?.mode ?? 'MATCH';
  const innerTen = overrides?.innerTen ?? false;

  return Shot.create({
    impactPoint: x !== null && x !== undefined && y !== null && y !== undefined ? new ImpactPoint(x, y) : null,
    score: new Score(score),
    mode: mode === 'SIGHTING' ? Mode.sighting() : Mode.match(),
    timestamp: new Date('2026-02-24T12:00:00.000Z'),
    shotNumber: 1,
    seriesNumber: 1,
    innerTen,
    deviceScore: overrides?.deviceScore === undefined ? undefined : new Score(overrides.deviceScore),
    calculatedScore: overrides?.calculatedScore === undefined ? undefined : new Score(overrides.calculatedScore),
    receivedAt: overrides?.receivedAt,
    sourceObservationId: overrides?.observationId,
    targetProfileId: overrides?.targetProfileId,
    scoringGaugeProfileId: overrides?.scoringGaugeProfileId,
  });
}

describe('RawShotPublisher', () => {
  let mqttClient: IMqttClientService;
  let eventBus: IEventBus;
  let laneIdentity: Pick<LaneIdentity, 'laneId'>;

  beforeEach(() => {
    vi.clearAllMocks();
    mqttClient = createMockMqttClient();
    eventBus = createMockEventBus();
    laneIdentity = { laneId: () => 'test-lane-uuid' };
    // Constructor subscribes to ShotRecorded
    new RawShotPublisher(mqttClient, eventBus, laneIdentity);
  });

  it('should subscribe to ShotRecorded events', () => {
    expect(eventBus.on).toHaveBeenCalledWith('ShotRecorded', expect.any(Function));
  });

  it('should publish shot data on ShotRecorded event', () => {
    const shot = createTestShot();
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-123',
      shot,
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    expect(mqttClient.publish).toHaveBeenCalledWith('saika/lane/test-lane-uuid/hardware/shot', expect.any(String), {
      qos: 1,
      retain: false,
    });
  });

  it('should include correct payload fields', () => {
    const shot = createTestShot({
      x: 3.2,
      y: -1.5,
      score: 98,
      deviceScore: 97,
      calculatedScore: 99,
      innerTen: false,
      receivedAt: new Date('2026-02-24T12:00:00.050Z'),
      observationId: '11111111-1111-4111-8111-111111111111',
      targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
      scoringGaugeProfileId: 'ISSF_CENTER_FIRE_9_65_2026',
    });
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-123',
      shot,
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    const publishedPayload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);

    expect(publishedPayload.laneId).toBe('test-lane-uuid');
    expect(publishedPayload.shotId).toBe(shot.id);
    expect(publishedPayload.x).toBe(3.2);
    expect(publishedPayload.y).toBe(-1.5);
    expect(publishedPayload.rawScoreX10).toBe(98);
    expect(publishedPayload.deviceScoreX10).toBe(97);
    expect(publishedPayload.calculatedScoreX10).toBe(99);
    expect(publishedPayload.effectiveScoreX10).toBe(98);
    expect(publishedPayload.receivedAt).toBe('2026-02-24T12:00:00.050Z');
    expect(publishedPayload.observationId).toBe('11111111-1111-4111-8111-111111111111');
    expect(publishedPayload.targetProfileId).toBe('ISSF_PISTOL_25M_PRECISION_2026');
    expect(publishedPayload.scoringGaugeProfileId).toBe('ISSF_CENTER_FIRE_9_65_2026');
    expect(publishedPayload.innerTen).toBe(false);
    expect(publishedPayload.mode).toBe('MATCH');
    expect(publishedPayload.timestamp).toBe('2026-02-24T12:00:00.000Z');
  });

  it('should handle null impactPoint (miss shot)', () => {
    const shot = createTestShot({ x: null, y: null, score: 0 });
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-123',
      shot,
      scoringMode: 'RING',
    };

    (eventBus as { emit: Function }).emit(event);

    const publishedPayload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);

    expect(publishedPayload.x).toBeNull();
    expect(publishedPayload.y).toBeNull();
    expect(publishedPayload.rawScoreX10).toBe(0);
  });

  it('should handle innerTen flag', () => {
    const shot = createTestShot({ score: 109, innerTen: true });
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-123',
      shot,
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    const publishedPayload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);

    expect(publishedPayload.rawScoreX10).toBe(109);
    expect(publishedPayload.innerTen).toBe(true);
  });

  it('should not publish when mqtt client is not connected', () => {
    (mqttClient.isConnected as ReturnType<typeof vi.fn>).mockReturnValue(false);

    const shot = createTestShot();
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-123',
      shot,
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    expect(mqttClient.publish).not.toHaveBeenCalled();
  });

  it('should publish with SIGHTING mode', () => {
    const shot = createTestShot({ mode: 'SIGHTING' });
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-123',
      shot,
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    const publishedPayload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);

    expect(publishedPayload.mode).toBe('SIGHTING');
  });

  it('should log error when publish fails', async () => {
    vi.useFakeTimers();
    (mqttClient.publish as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('publish error'));

    const shot = createTestShot();
    const event: ShotRecordedEvent = {
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: 'session-123',
      shot,
      scoringMode: 'DECIMAL',
    };

    (eventBus as { emit: Function }).emit(event);

    await vi.advanceTimersByTimeAsync(0);

    expect(mockLogger.error).toHaveBeenCalledWith(
      '[RawShotPublisher] Failed to publish shot',
      'mqtt',
      expect.objectContaining({ error: 'publish error' }),
    );
    vi.useRealTimers();
  });
});
