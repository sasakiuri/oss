// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClockQualityPolicy } from '@/main/modules/mqtt/domain/ClockQualityPolicy';
import { LaneTimingEvidencePolicy } from '@/main/modules/mqtt/domain/LaneTimingEvidencePolicy';
import { TimedTargetReadinessPolicy } from '@/main/modules/mqtt/domain/TimedTargetReadinessPolicy';
import { FakeMqttTransport } from '../../../../../helpers/FakeMqttTransport';
import {
  LANE_ID,
  SECOND_LANE_ID,
  COMPETITION_ID,
  RECOVERY_RUN_ID,
  hardwareState,
  activeTimedLaneState,
  createService,
  createCompetition,
  createCompetitionGroup,
  publishedCommand,
  acknowledgeCompetitionCommand,
} from '../../../../../helpers/mqtt/directorMqttFixtures';

describe('DirectorMqttService', () => {
  let transport: FakeMqttTransport;

  beforeEach(() => {
    transport = new FakeMqttTransport();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('checks every selected Lane before a timed start and accepts measured settings with external signals', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    const created = await createCompetitionGroup(service, COMPETITION_ID, 'BR60S', [LANE_ID, SECOND_LANE_ID]);
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
      ...created,
      phase: 'MATCH',
      publishedAt: new Date().toISOString(),
    });
    for (const laneId of [LANE_ID, SECOND_LANE_ID])
      transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${laneId}/state`, activeTimedLaneState(laneId));
    service.setTimedTargetReadinessPolicy(
      new TimedTargetReadinessPolicy(() => ({
        windowEnforcement: 'REQUIRED',
        boundedShotTiming: 'REQUIRED',
        physicalSignals: 'DISABLED',
      })),
    );
    const capabilities = {
      competitionProtocolVersions: [1],
      rulePacks: [],
      timedTargetPolicy: {
        enforcementMode: 'REQUIRED',
        shotTiming: {
          mode: 'BOUNDED',
          maximumReceiptDelayMilliseconds: 200,
          clockUncertaintyMilliseconds: 20,
        },
      },
      targetIntegration: { schemaVersion: 1, timedTarget: { actuation: 'NOT_INTEGRATED', feedback: 'NOT_INTEGRATED' } },
    };
    transport.emitMessage(`saika/lane/${LANE_ID}/hardware/state`, { ...hardwareState(), capabilities });
    transport.emitMessage(`saika/lane/${SECOND_LANE_ID}/hardware/state`, {
      ...hardwareState(),
      laneId: SECOND_LANE_ID,
    });
    const input = {
      competitionId: COMPETITION_ID,
      programId: 'P25_MATCH_PRECISION_240',
      purpose: 'MATCH' as const,
      stageIndex: 1,
      seriesIndex: 0,
    };
    const before = transport.publications.length;
    await expect(service.startTimedTarget(input)).rejects.toThrow('Timed target readiness');
    expect(transport.publications).toHaveLength(before);
    expect(service.getTimedTargetStartIssues([LANE_ID, SECOND_LANE_ID])).toHaveLength(2);
    transport.emitMessage(`saika/lane/${SECOND_LANE_ID}/hardware/state`, {
      ...hardwareState(),
      laneId: SECOND_LANE_ID,
      capabilities,
    });
    expect(service.getTimedTargetStartIssues([LANE_ID, SECOND_LANE_ID])).toEqual([]);
    const starting = service.startTimedTarget(input);
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/command/start-timed-target'))).toBe(true),
    );
    const commandId = publishedCommand(transport, 'start-timed-target').commandId;
    for (const laneId of [LANE_ID, SECOND_LANE_ID])
      transport.emitMessage(
        `saika/competition/${COMPETITION_ID}/command/start-timed-target/acknowledgement/${laneId}`,
        {
          commandId,
          laneId,
          status: 'done',
          acknowledgedAt: new Date().toISOString(),
        },
      );
    expect((await starting).success).toBe(true);
    await service.disconnect();
  });

  it('keeps timed shoot-off readiness independent from generic shoot-off timing', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    const created = await createCompetitionGroup(service, COMPETITION_ID, 'BR60S', [LANE_ID, SECOND_LANE_ID]);
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
      ...created,
      phase: 'MATCH',
      roundName: 'Final',
      publishedAt: new Date().toISOString(),
    });
    for (const laneId of [LANE_ID, SECOND_LANE_ID])
      transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${laneId}/state`, {
        ...activeTimedLaneState(laneId),
        phase: 'SERIES_COMPLETE',
      });
    service.setTimedTargetReadinessPolicy(
      new TimedTargetReadinessPolicy(() => ({
        windowEnforcement: 'REQUIRED',
        boundedShotTiming: 'ADVISORY',
        physicalSignals: 'DISABLED',
      })),
    );
    const before = transport.publications.length;
    await expect(
      service.startShootOff({
        competitionId: COMPETITION_ID,
        runId: RECOVERY_RUN_ID,
        iteration: 1,
        timing: { type: 'TIMED_TARGET', programId: 'P25_FINAL_SHOOT_OFF', participantExecution: 'SIMULTANEOUS' },
        shotsPerLane: 5,
        eligibleLaneIds: [LANE_ID, SECOND_LANE_ID],
      }),
    ).rejects.toThrow('Timed target readiness');
    expect(transport.publications).toHaveLength(before);
    const starting = service.startShootOff({
      competitionId: COMPETITION_ID,
      runId: RECOVERY_RUN_ID,
      iteration: 1,
      timing: { type: 'GENERIC', durationSeconds: 50 },
      shotsPerLane: 1,
      eligibleLaneIds: [LANE_ID, SECOND_LANE_ID],
    });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/command/start-shoot-off'))).toBe(true),
    );
    const commandId = publishedCommand(transport, 'start-shoot-off').commandId;
    for (const laneId of [LANE_ID, SECOND_LANE_ID])
      transport.emitMessage(`saika/competition/${COMPETITION_ID}/command/start-shoot-off/acknowledgement/${laneId}`, {
        commandId,
        laneId,
        status: 'done',
        acknowledgedAt: new Date().toISOString(),
      });
    expect((await starting).success).toBe(true);
    await service.disconnect();
  });

  it('requires measured Lane evidence before publishing start intent while leaving manual operation selectable', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    service.setTimingEvidencePolicy(new LaneTimingEvidencePolicy(() => 'REQUIRED'));
    const before = transport.publications.length;
    await expect(service.startSighting({ competitionId: COMPETITION_ID, durationSeconds: 900 })).rejects.toThrow(
      'Timing evidence',
    );
    expect(transport.publications).toHaveLength(before);
    expect(service.getSnapshot().competitions[0]?.pendingTimer).toBeUndefined();
    service.setTimingEvidencePolicy(new LaneTimingEvidencePolicy(() => 'ADVISORY'));
    expect(service.getTimingEvidenceStartIssues([LANE_ID]).every((issue) => !issue.blocking)).toBe(true);
    service.setTimingEvidencePolicy(new LaneTimingEvidencePolicy(() => 'DISABLED'));
    expect(service.getTimingEvidenceStartIssues([LANE_ID])).toEqual([]);
    await service.disconnect();
  });

  it('enforces a runtime clock policy change before publishing any start intent', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    service.setClockQualityPolicy(new ClockQualityPolicy({ mode: 'REQUIRED' }));
    expect(service.getClockStartIssues([LANE_ID])).toEqual([
      expect.objectContaining({ code: 'CLOCK_QUALITY', blocking: true }),
    ]);
    const publicationCount = transport.publications.length;
    await expect(service.startSighting({ competitionId: COMPETITION_ID, durationSeconds: 900 })).rejects.toThrow(
      'Fresh GOOD clock-quality samples',
    );
    expect(transport.publications).toHaveLength(publicationCount);
    expect(service.getSnapshot().competitions[0]?.pendingTimer).toBeUndefined();

    service.setClockQualityPolicy(new ClockQualityPolicy({ mode: 'DISABLED' }));
    expect(service.getClockStartIssues([LANE_ID])).toEqual([]);
    service.setClockQualityPolicy(new ClockQualityPolicy({ mode: 'ADVISORY' }));
    expect(service.getClockStartIssues([LANE_ID])).toEqual([
      expect.objectContaining({ code: 'CLOCK_QUALITY', blocking: false }),
    ]);
    const start = service.startSighting({ competitionId: COMPETITION_ID, durationSeconds: 900 });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/command/start-sighting'))).toBe(true),
    );
    acknowledgeCompetitionCommand(transport, 'start-sighting', publishedCommand(transport, 'start-sighting').commandId);
    expect((await start).success).toBe(true);
    await service.disconnect();
  });

  it.each(['ADVISORY', 'REQUIRED'] as const)('reports expired clock samples under %s policy', async (mode) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-08T00:00:00.000Z'));
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    transport.emitMessage(`saika/lane/${LANE_ID}/hardware/state`, hardwareState());
    service.setClockQualityPolicy(new ClockQualityPolicy({ mode, maxSampleAgeMilliseconds: 1000 }));
    const probe = service.probeLaneClock(LANE_ID);
    await vi.advanceTimersByTimeAsync(0);
    const command = publishedCommand(transport, 'probe-clock');
    transport.emitMessage(`saika/lane/${LANE_ID}/command/probe-clock/acknowledgement`, {
      commandId: command.commandId,
      laneId: LANE_ID,
      status: 'done',
      acknowledgedAt: new Date().toISOString(),
      data: {
        directorSentAt: new Date().toISOString(),
        laneReceivedAt: new Date().toISOString(),
        laneSentAt: new Date().toISOString(),
      },
    });
    expect((await probe).assessment.status).toBe('GOOD');
    expect(service.getClockStartIssues([LANE_ID])).toEqual([]);
    vi.setSystemTime(new Date('2026-09-08T00:00:01.001Z'));
    expect(service.getClockStartIssues([LANE_ID])).toEqual([
      expect.objectContaining({ code: 'CLOCK_QUALITY', blocking: mode === 'REQUIRED' }),
    ]);
    await service.disconnect();
  });

  it('checks actual start participants before publishing sighting or match commands', async () => {
    const assertPhaseStartAllowed = vi.fn(() => {
      throw new Error('Relay checks outstanding');
    });
    const service = createService(transport, vi.fn(), { assertPhaseStartAllowed });
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    const count = transport.publications.length;
    await expect(service.startSighting({ competitionId: COMPETITION_ID, durationSeconds: 900 })).rejects.toThrow(
      'Relay checks outstanding',
    );
    expect(assertPhaseStartAllowed).toHaveBeenCalledWith({
      competitionId: COMPETITION_ID,
      phase: 'SIGHTING',
      laneIds: [LANE_ID],
    });
    expect(transport.publications).toHaveLength(count);
    const state = service.getSnapshot().competitions[0]!;
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
      ...state,
      phase: 'SIGHTING_COMPLETE',
      publishedAt: new Date().toISOString(),
    });
    await expect(service.startMatch({ competitionId: COMPETITION_ID, durationSeconds: 4500 })).rejects.toThrow(
      'Relay checks outstanding',
    );
    expect(assertPhaseStartAllowed).toHaveBeenLastCalledWith({
      competitionId: COMPETITION_ID,
      phase: 'MATCH',
      laneIds: [LANE_ID],
    });
    expect(transport.publications).toHaveLength(count);
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
      ...state,
      phase: 'MATCH',
      publishedAt: new Date().toISOString(),
    });
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`, activeTimedLaneState(LANE_ID));
    await expect(
      service.startTimedTarget({
        competitionId: COMPETITION_ID,
        purpose: 'SIGHTING',
        programId: 'P25_SIGHTING_PRECISION_240',
        stageIndex: 1,
        seriesIndex: 0,
      }),
    ).rejects.toThrow('Relay checks outstanding');
    expect(assertPhaseStartAllowed).toHaveBeenLastCalledWith({
      competitionId: COMPETITION_ID,
      phase: 'SIGHTING',
      laneIds: [LANE_ID],
    });
    expect(transport.publications).toHaveLength(count);
    await service.disconnect();
  });
});
