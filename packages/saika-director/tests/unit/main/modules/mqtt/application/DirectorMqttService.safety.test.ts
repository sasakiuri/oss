// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectorMqttService } from '@/main/modules/mqtt/application/DirectorMqttService';
import { FakeMqttTransport } from '../../../../../helpers/FakeMqttTransport';
import {
  LANE_ID,
  COMPETITION_ID,
  INTERRUPTION_ID,
  hardwareState,
  createService,
  createCompetition,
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

  it('fans out independent safety STOP and explicit clear commands with Lane acknowledgements', async () => {
    const service = createService(transport);
    const safetyStopId = '77777777-7777-4777-8777-777777777777';
    await service.connect('mqtt://localhost:1883');
    transport.emitMessage(`saika/lane/${LANE_ID}/hardware/state`, hardwareState());

    const stopping = service.activateSafetyStop({
      laneIds: [LANE_ID],
      safetyStopId,
      reason: 'Person forward of firing line',
      officialName: 'CRO One',
    });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/command/activate-safety-stop'))).toBe(true),
    );
    const stopPublication = transport.publications.find((entry) =>
      entry.topic.endsWith('/command/activate-safety-stop'),
    )!;
    const stopCommand = JSON.parse(stopPublication.payload) as {
      commandId: string;
      safetyStopId: string;
      reason: string;
      issuedBy: string;
    };
    expect(stopCommand).toMatchObject({ safetyStopId, reason: 'Person forward of firing line', issuedBy: 'CRO One' });
    transport.emitMessage(`saika/lane/${LANE_ID}/command/activate-safety-stop/acknowledgement`, {
      commandId: stopCommand.commandId,
      laneId: LANE_ID,
      status: 'done',
      data: { safetyStopId, status: 'STOPPED', timerRestarted: false },
      acknowledgedAt: new Date().toISOString(),
    });
    await expect(stopping).resolves.toMatchObject({ success: true });

    transport.emitMessage(`saika/lane/${LANE_ID}/safety/state`, {
      laneId: LANE_ID,
      status: 'STOPPED',
      safetyStopId,
      reason: 'Person forward of firing line',
      stoppedBy: 'CRO One',
      stoppedAt: new Date().toISOString(),
      timerSnapshot: null,
      clearedBy: null,
      clearanceReason: null,
      clearedAt: null,
      publishedAt: new Date().toISOString(),
    });
    expect(service.getSnapshot().lanes[0]?.safetyState).toMatchObject({ status: 'STOPPED', safetyStopId });

    const clearing = service.clearSafetyStop({
      laneIds: [LANE_ID],
      safetyStopId,
      clearanceReason: 'Range inspected',
      officialName: 'CRO One',
    });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/command/clear-safety-stop'))).toBe(true),
    );
    const clearPublication = transport.publications.find((entry) =>
      entry.topic.endsWith('/command/clear-safety-stop'),
    )!;
    const clearCommand = JSON.parse(clearPublication.payload) as {
      commandId: string;
      confirmedSafe: boolean;
      clearanceReason: string;
    };
    expect(clearCommand).toMatchObject({ confirmedSafe: true, clearanceReason: 'Range inspected' });
    transport.emitMessage(`saika/lane/${LANE_ID}/command/clear-safety-stop/acknowledgement`, {
      commandId: clearCommand.commandId,
      laneId: LANE_ID,
      status: 'done',
      data: { safetyStopId, status: 'CLEAR', timerRestarted: false },
      acknowledgedAt: new Date().toISOString(),
    });
    await expect(clearing).resolves.toMatchObject({ success: true });
  });

  it('sends safety STOP while a competition command is awaiting acknowledgement and queues clearance behind STOP', async () => {
    const service = new DirectorMqttService(
      { directorId: 'director-test', commandTimeoutMs: 10_000, startDelayMs: 0 },
      {},
      transport,
    );
    await service.connect('mqtt://localhost:1883');
    transport.emitMessage(`saika/lane/${LANE_ID}/state`, hardwareState());
    const created = await createCompetition(service);
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
      ...created,
      phase: 'MATCH',
      publishedAt: new Date().toISOString(),
    });
    const pausing = service.pauseLaneTimer({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      interruptionId: INTERRUPTION_ID,
    });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/pause-timer'))).toBe(true),
    );
    const stopping = service.activateSafetyStop({
      laneIds: [LANE_ID],
      safetyStopId: INTERRUPTION_ID,
      reason: 'Range inspection',
      officialName: 'CRO',
    });
    const clearing = service.clearSafetyStop({
      laneIds: [LANE_ID],
      safetyStopId: INTERRUPTION_ID,
      clearanceReason: 'Range checked',
      officialName: 'CRO',
    });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/activate-safety-stop'))).toBe(true),
    );
    expect(transport.publications.some((entry) => entry.topic.endsWith('/clear-safety-stop'))).toBe(false);

    const acknowledge = (action: string) => {
      const publication = transport.publications.find((entry) => entry.topic.endsWith(`/command/${action}`))!;
      transport.emitMessage(`${publication.topic}/acknowledgement`, {
        commandId: (JSON.parse(publication.payload) as { commandId: string }).commandId,
        laneId: LANE_ID,
        status: 'done',
        acknowledgedAt: new Date().toISOString(),
      });
    };
    acknowledge('activate-safety-stop');
    await expect(stopping).resolves.toMatchObject({ success: true });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/clear-safety-stop'))).toBe(true),
    );
    acknowledge('clear-safety-stop');
    await expect(clearing).resolves.toMatchObject({ success: true });
    acknowledge('pause-timer');
    await expect(pausing).resolves.toMatchObject({ success: true });
    await service.disconnect();
  });

  it('blocks a firing start while a Lane safety STOP is retained', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    transport.emitMessage(`saika/lane/${LANE_ID}/hardware/state`, hardwareState());
    await createCompetition(service);
    transport.emitMessage(`saika/lane/${LANE_ID}/safety/state`, {
      laneId: LANE_ID,
      status: 'STOPPED',
      safetyStopId: '77777777-7777-4777-8777-777777777777',
      reason: 'Emergency',
      stoppedBy: 'CRO One',
      stoppedAt: new Date().toISOString(),
      timerSnapshot: null,
      clearedBy: null,
      clearanceReason: null,
      clearedAt: null,
      publishedAt: new Date().toISOString(),
    });

    await expect(service.startSighting({ competitionId: COMPETITION_ID, durationSeconds: 600 })).rejects.toThrow(
      'safety STOP is active',
    );
    expect(transport.publications.some((entry) => entry.topic.endsWith('/command/start-sighting'))).toBe(false);
  });
});
