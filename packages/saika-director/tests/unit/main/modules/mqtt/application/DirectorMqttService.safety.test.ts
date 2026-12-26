// SPDX-License-Identifier: Apache-2.0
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
  laneCommandTopic,
  laneCompetitionCommandTopic,
  acknowledgeLaneCommand,
  acknowledgeLaneCompetitionCommand,
  waitForPublication,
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
    const { command: stopCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'activate-safety-stop'),
    );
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
    const { command: clearCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'clear-safety-stop'),
    );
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
    const { command: pauseCommand } = await waitForPublication(
      transport,
      laneCompetitionCommandTopic(LANE_ID, 'pause-timer'),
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
    const { command: stopCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'activate-safety-stop'),
    );
    expect(transport.publications.some((entry) => entry.topic.endsWith('/clear-safety-stop'))).toBe(false);

    acknowledgeLaneCommand(transport, LANE_ID, 'activate-safety-stop', stopCommand.commandId);
    await expect(stopping).resolves.toMatchObject({ success: true });
    const { command: clearCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'clear-safety-stop'),
    );
    acknowledgeLaneCommand(transport, LANE_ID, 'clear-safety-stop', clearCommand.commandId);
    await expect(clearing).resolves.toMatchObject({ success: true });
    acknowledgeLaneCompetitionCommand(transport, LANE_ID, 'pause-timer', { commandId: pauseCommand.commandId });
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
