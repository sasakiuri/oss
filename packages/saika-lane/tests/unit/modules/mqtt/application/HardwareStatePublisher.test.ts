// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HardwareStatePublisher } from '@/main/modules/mqtt/application/HardwareStatePublisher';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import type { ConnectionEstablishedEvent, ConnectionLostEvent } from '@/main/shared-infra/events/coreEvents';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { createMockEventBus, createMockMqttClient } from '../../../../helpers/mockDependencies';

// ── mock logger ────────────────────────────────────────────────
const mockLogger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => mockLogger,
}));

describe('HardwareStatePublisher', () => {
  let mqttClient: IMqttClientService;
  let eventBus: IEventBus;
  let laneIdentity: Pick<LaneIdentity, 'laneId' | 'laneAlias'>;
  let publisher: HardwareStatePublisher;

  beforeEach(() => {
    vi.useFakeTimers();
    mqttClient = createMockMqttClient();
    eventBus = createMockEventBus();
    laneIdentity = { laneId: vi.fn(() => 'test-lane-uuid'), laneAlias: vi.fn(() => 'Lane 1') };
    publisher = new HardwareStatePublisher(mqttClient, eventBus, laneIdentity, '1.0.0');
  });

  afterEach(() => {
    publisher.stopHeartbeat();
    vi.useRealTimers();
  });

  it('should subscribe to ConnectionEstablished and ConnectionLost events', () => {
    expect(eventBus.on).toHaveBeenCalledWith('ConnectionEstablished', expect.any(Function));
    expect(eventBus.on).toHaveBeenCalledWith('ConnectionLost', expect.any(Function));
  });

  it('reports effective timing settings again on each heartbeat and keeps the will offline', () => {
    let mode: 'BOUNDED' | 'TIMESTAMP' = 'BOUNDED';
    publisher = new HardwareStatePublisher(mqttClient, eventBus, laneIdentity, '1.0.0', () => ({
      competitionProtocolVersions: [1],
      rulePacks: [],
      timedTargetPolicy: {
        enforcementMode: 'ADVISORY',
        shotTiming: {
          mode,
          maximumReceiptDelayMilliseconds: null,
          clockUncertaintyMilliseconds: null,
        },
      },
    }));
    publisher.publishState();
    expect(JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1])).toMatchObject({
      capabilities: { timedTargetPolicy: { enforcementMode: 'ADVISORY', shotTiming: { mode: 'BOUNDED' } } },
    });
    mode = 'TIMESTAMP';
    publisher.startHeartbeat();
    vi.advanceTimersByTime(60_000);
    expect(JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1])).toMatchObject({
      capabilities: { timedTargetPolicy: { shotTiming: { mode: 'TIMESTAMP' } } },
    });
    expect(JSON.parse(publisher.getWillPayload())).toMatchObject({ connection: { status: 'offline' } });
  });

  it('should publish connected state on ConnectionEstablished', () => {
    const event: ConnectionEstablishedEvent = {
      type: 'ConnectionEstablished',
      timestamp: Date.now(),
      aggregateId: 'conn-123',
      manufacturer: TargetManufacturer.kohto(),
      portPath: 'COM3',
      deviceId: null,
    };

    (eventBus as { emit: Function }).emit(event);

    expect(mqttClient.publish).toHaveBeenCalledWith(
      'saika/lane/test-lane-uuid/hardware/state',
      expect.stringContaining('"status":"connected"'),
      { qos: 1, retain: true },
    );
  });

  it('should include manufacturer and portPath in connected state', () => {
    const event: ConnectionEstablishedEvent = {
      type: 'ConnectionEstablished',
      timestamp: Date.now(),
      aggregateId: 'conn-123',
      manufacturer: TargetManufacturer.sius(),
      portPath: '/dev/ttyUSB0',
      deviceId: 'HS25',
    };

    (eventBus as { emit: Function }).emit(event);

    const publishedPayload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);
    expect(publishedPayload.connection).toMatchObject({
      status: 'connected',
      manufacturer: 'SIUS',
      deviceId: 'HS25',
      portPath: '/dev/ttyUSB0',
      connectionId: 'conn-123',
    });
  });

  it('should publish disconnected state on ConnectionLost', () => {
    const event: ConnectionLostEvent = {
      type: 'ConnectionLost',
      timestamp: Date.now(),
      aggregateId: 'conn-123',
      reason: 'USB disconnected',
    };

    (eventBus as { emit: Function }).emit(event);

    expect(mqttClient.publish).toHaveBeenCalledWith(
      'saika/lane/test-lane-uuid/hardware/state',
      expect.stringContaining('"status":"disconnected"'),
      { qos: 1, retain: true },
    );
  });

  it('keeps the replacement in retained state and heartbeats after a delayed loss of its predecessor', () => {
    eventBus.emit({
      type: 'ConnectionEstablished',
      timestamp: Date.now(),
      aggregateId: 'replacement',
      manufacturer: TargetManufacturer.kohto(),
      portPath: 'COM3',
      deviceId: 'BPT216',
    });
    publisher.startHeartbeat();
    vi.mocked(mqttClient.publish).mockClear();
    const lost: ConnectionLostEvent = {
      type: 'ConnectionLost',
      timestamp: Date.now(),
      aggregateId: 'previous',
      reason: 'Device removed',
    };
    eventBus.emit(lost);
    expect(mqttClient.publish).not.toHaveBeenCalled();

    vi.advanceTimersByTime(60_000);
    expect(JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]).connection).toMatchObject({
      status: 'connected',
      connectionId: 'replacement',
      deviceId: 'BPT216',
    });
    eventBus.emit({ ...lost, aggregateId: 'replacement' });
    expect(JSON.parse(vi.mocked(mqttClient.publish).mock.calls.at(-1)![1]).connection.status).toBe('disconnected');
  });

  it('should not publish when mqtt client is not connected', () => {
    (mqttClient.isConnected as ReturnType<typeof vi.fn>).mockReturnValue(false);

    publisher.publishState();

    expect(mqttClient.publish).not.toHaveBeenCalled();
  });

  it('should include laneId, laneAlias, and appVersion in payload', () => {
    publisher.publishState();

    const publishedPayload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);
    expect(publishedPayload.laneId).toBe('test-lane-uuid');
    expect(publishedPayload.laneAlias).toBe('Lane 1');
    expect(publishedPayload.appVersion).toBe('1.0.0');
    expect(publishedPayload.publishedAt).toBeDefined();
  });

  it('advertises exact Rule Pack support when a capability catalog is supplied', () => {
    const capablePublisher = new HardwareStatePublisher(mqttClient, eventBus, laneIdentity, '1.0.0', {
      competitionProtocolVersions: [1],
      rulePacks: [
        {
          id: 'ISSF:2026:AR60:QUALIFICATION',
          schemaVersion: 1,
          fingerprint: { algorithm: 'SHA-256', value: 'a'.repeat(64) },
        },
      ],
      targetIntegration: {
        schemaVersion: 1,
        timedTarget: { actuation: 'NOT_INTEGRATED', feedback: 'NOT_INTEGRATED' },
      },
    });

    capablePublisher.publishState();

    const publishedPayload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);
    expect(publishedPayload.capabilities).toEqual({
      competitionProtocolVersions: [1],
      rulePacks: [
        expect.objectContaining({
          id: 'ISSF:2026:AR60:QUALIFICATION',
          fingerprint: expect.objectContaining({ value: 'a'.repeat(64) }),
        }),
      ],
      targetIntegration: {
        schemaVersion: 1,
        timedTarget: { actuation: 'NOT_INTEGRATED', feedback: 'NOT_INTEGRATED' },
      },
    });
  });

  it('should use the Lane alias supplied for the current MQTT connection', () => {
    publisher.setRuntimeLaneAlias('Lane 7');
    publisher.publishState();

    const publishedPayload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);
    expect(publishedPayload.laneAlias).toBe('Lane 7');
    expect(JSON.parse(publisher.getWillPayload()).laneAlias).toBe('Lane 7');
  });

  it('should return to the stored Lane alias after clearing the runtime value', () => {
    publisher.setRuntimeLaneAlias('Lane 7');
    publisher.setRuntimeLaneAlias(null);
    publisher.publishState();

    const publishedPayload = JSON.parse((mqttClient.publish as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string);
    expect(publishedPayload.laneAlias).toBe('Lane 1');
  });

  // ── Heartbeat ──
  describe('heartbeat', () => {
    it('should publish state at interval', () => {
      publisher.startHeartbeat(1000);

      vi.advanceTimersByTime(3000);

      // 3 heartbeat calls
      expect(mqttClient.publish).toHaveBeenCalledTimes(3);
    });

    it('should stop publishing when stopHeartbeat is called', () => {
      publisher.startHeartbeat(1000);

      vi.advanceTimersByTime(2000);
      publisher.stopHeartbeat();
      vi.advanceTimersByTime(3000);

      // Only 2 calls before stop
      expect(mqttClient.publish).toHaveBeenCalledTimes(2);
    });

    it('should restart heartbeat when startHeartbeat is called again', () => {
      publisher.startHeartbeat(1000);
      vi.advanceTimersByTime(1500);

      publisher.startHeartbeat(2000);
      vi.advanceTimersByTime(4000);

      // 1 from first timer + 2 from second timer
      expect(mqttClient.publish).toHaveBeenCalledTimes(3);
    });
  });

  // ── Will ──
  describe('will', () => {
    it('should return correct will topic', () => {
      expect(publisher.getWillTopic()).toBe('saika/lane/test-lane-uuid/hardware/state');
    });

    it('should return will payload with offline status', () => {
      const payload = JSON.parse(publisher.getWillPayload());
      expect(payload.connection.status).toBe('offline');
      expect(payload.laneId).toBe('test-lane-uuid');
      expect(payload.appVersion).toBe('1.0.0');
    });
  });

  it('should publish and await a retained offline state for graceful disconnect', async () => {
    await publisher.publishOfflineState();

    expect(mqttClient.publish).toHaveBeenCalledWith(
      'saika/lane/test-lane-uuid/hardware/state',
      expect.stringContaining('"status":"offline"'),
      { qos: 1, retain: true },
    );
  });

  it('should suppress later hardware updates until MQTT publishing resumes', async () => {
    await publisher.publishOfflineState();
    vi.mocked(mqttClient.publish).mockClear();

    (eventBus as { emit: Function }).emit({
      type: 'ConnectionLost',
      timestamp: Date.now(),
      aggregateId: 'conn-123',
      reason: 'USB disconnected',
    } satisfies ConnectionLostEvent);
    expect(mqttClient.publish).not.toHaveBeenCalled();

    publisher.resumePublishing();
    publisher.publishState();
    expect(mqttClient.publish).toHaveBeenCalledWith(
      'saika/lane/test-lane-uuid/hardware/state',
      expect.stringContaining('"status":"disconnected"'),
      { qos: 1, retain: true },
    );
  });

  describe('before the Lane ID is known', () => {
    const LANE_ID = '550e8400-e29b-41d4-a716-446655440000';

    beforeEach(() => {
      vi.mocked(laneIdentity.laneId).mockReturnValue('');
    });

    it('publishes no hardware state, heartbeat or offline state', async () => {
      publisher.publishState();
      (eventBus as { emit: Function }).emit({
        type: 'ConnectionLost',
        timestamp: Date.now(),
        aggregateId: 'conn-123',
        reason: 'USB disconnected',
      } satisfies ConnectionLostEvent);
      publisher.startHeartbeat(1000);
      vi.advanceTimersByTime(3000);
      await publisher.publishOfflineState();

      expect(mqttClient.publish).not.toHaveBeenCalled();
    });

    it('offers no will topic', () => {
      expect(publisher.getWillTopic()).toBeNull();
    });

    it('publishes on the next heartbeat once settings give the Lane its ID', () => {
      publisher.startHeartbeat(1000);
      vi.advanceTimersByTime(1000);
      expect(mqttClient.publish).not.toHaveBeenCalled();

      vi.mocked(laneIdentity.laneId).mockReturnValue(LANE_ID);
      vi.advanceTimersByTime(1000);

      expect(mqttClient.publish).toHaveBeenCalledExactlyOnceWith(
        `saika/lane/${LANE_ID}/hardware/state`,
        expect.stringContaining(`"laneId":"${LANE_ID}"`),
        { qos: 1, retain: true },
      );
      expect(publisher.getWillTopic()).toBe(`saika/lane/${LANE_ID}/hardware/state`);
    });
  });

  // ── Error handling ──
  it('should log error when publish fails', async () => {
    (mqttClient.publish as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('publish error'));

    publisher.publishState();

    // Allow the promise rejection to be handled
    await vi.advanceTimersByTimeAsync(0);

    expect(mockLogger.error).toHaveBeenCalledWith(
      '[HardwareStatePublisher] Failed to publish state',
      'mqtt',
      expect.objectContaining({ error: 'publish error' }),
    );
  });
});
