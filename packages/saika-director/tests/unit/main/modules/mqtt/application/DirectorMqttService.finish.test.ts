// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectorMqttService } from '@/main/modules/mqtt/application/DirectorMqttService';
import { FakeMqttTransport } from '../../../../../helpers/FakeMqttTransport';
import {
  LANE_ID,
  COMPETITION_ID,
  SESSION_ID,
  PARTICIPANT_ID,
  COMMAND_TIMEOUT_MS,
  createService,
  createCompetition,
  finalLaneState,
  finalLaneScore,
  emitFinalLaneSnapshots,
  competitionCommandTopic,
  laneCommandTopic,
  acknowledgeCompetitionCommand,
  acknowledgeLaneCommand,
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

  it('captures final MQTT result data before clearing retained competition topics', async () => {
    vi.useFakeTimers();
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/assignment`, {
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      athlete: { startNumber: 1, id: PARTICIPANT_ID, name: 'Athlete', teamName: 'Team' },
      assignedAt: new Date().toISOString(),
      publishedAt: new Date().toISOString(),
    });
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score`, {
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      sessionId: SESSION_ID,
      totalScoreX10: 105,
      totalShotCount: 1,
      acc: 'DECIMAL',
      stages: [
        {
          stageIndex: 1,
          stageName: 'Match',
          stageTotalX10: 105,
          series: [{ seriesIndex: 0, shots: [105], seriesTotalX10: 105, isComplete: false }],
        },
      ],
      publishedAt: new Date().toISOString(),
    });
    const shot = {
      laneId: LANE_ID,
      shotId: '55555555-5555-4555-8555-555555555555',
      x: 0,
      y: 0,
      rawScoreX10: 105,
      innerTen: false,
      mode: 'MATCH',
      timestamp: new Date().toISOString(),
      competitionId: COMPETITION_ID,
      sessionId: SESSION_ID,
      stageIndex: 1,
      scored: true,
      seriesIndex: 0,
      shotNumberInSeries: 1,
      isRecorded: true,
      isReplay: false,
      publishedAt: new Date().toISOString(),
    };
    const topic = `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/shot`;
    // Contradictory deliveries must not occupy a shot ID before its valid original arrives.
    transport.emitMessage(topic, { ...shot, mode: 'SIGHTING', rawScoreX10: 91 });
    transport.emitMessage(topic, { ...shot, rawScoreX10: 99, effectiveScoreX10: 105 });
    transport.emitMessage(topic, shot);
    // A replayed delivery of the same shot is kept once.
    transport.emitMessage(topic, { ...shot, isReplay: true });
    const beforeCleanup = vi.fn().mockResolvedValue(true);

    const finishing = service.finishCompetition({
      competitionId: COMPETITION_ID,
      beforeCleanup,
      beforeDataClear: () => {
        // A late retained delivery during the data guard must not replace the validated snapshot.
        transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score`, finalLaneScore(105));
      },
    });
    const { command } = await waitForPublication(transport, competitionCommandTopic('finish-competition'));
    acknowledgeCompetitionCommand(transport, 'finish-competition', command.commandId);

    await vi.advanceTimersByTimeAsync(0);
    expect(beforeCleanup).not.toHaveBeenCalled();
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`, finalLaneState());
    await vi.advanceTimersByTimeAsync(1);
    expect(beforeCleanup).not.toHaveBeenCalled();
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score`, finalLaneScore(105));
    // The matching state and score can still arrive just before the snapshot deadline.
    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS - 2);
    expect(beforeCleanup).not.toHaveBeenCalled();

    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`,
      finalLaneState(command.commandId),
    );
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score`,
      finalLaneScore(110, command.commandId),
    );

    const { command: leaveCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'leave-competition'),
    );
    expect(beforeCleanup).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({
        laneId: LANE_ID,
        assignment: expect.objectContaining({ athlete: expect.objectContaining({ id: PARTICIPANT_ID }) }),
        score: expect.objectContaining({ totalScoreX10: 110 }),
        shots: [expect.objectContaining({ rawScoreX10: 105 })],
      }),
    ]);
    transport.emitMessage(`saika/lane/${LANE_ID}/command/leave-competition/acknowledgement`, {
      commandId: leaveCommand.commandId,
      laneId: LANE_ID,
      status: 'error',
      error: { code: 'MQTT_NOT_IN_COMPETITION', message: 'Lane already left the competition' },
      acknowledgedAt: new Date().toISOString(),
    });

    await expect(finishing).resolves.toMatchObject({ success: true });
    expect(
      transport.publications
        .filter((entry) => entry.options.retain && entry.payload === '')
        .map((entry) => entry.topic),
    ).toEqual(
      expect.arrayContaining([
        `saika/competition/${COMPETITION_ID}/state`,
        `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`,
        `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score`,
        `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/assignment`,
        `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/timed-target/state`,
        `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/qualification-recovery/state`,
        `saika/competition/${COMPETITION_ID}/cue`,
      ]),
    );
    expect(service.getSnapshot()).toMatchObject({ activeCompetitionId: null, competitions: [] });
  });

  it('atomically marks result-free completion as prepared before Lane cleanup', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    const stateTopic = `saika/competition/${COMPETITION_ID}/state`;
    const initialStatePublicationCount = transport.publications.filter(
      (entry) => entry.topic === stateTopic && entry.payload !== '',
    ).length;

    const finishing = service.finishCompetition({ competitionId: COMPETITION_ID });
    const { command: finishCommand } = await waitForPublication(
      transport,
      competitionCommandTopic('finish-competition'),
    );
    acknowledgeCompetitionCommand(transport, 'finish-competition', finishCommand.commandId);

    const { command: leaveCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'leave-competition'),
    );
    const completionPublications = transport.publications
      .filter((entry) => entry.topic === stateTopic && entry.payload !== '')
      .slice(initialStatePublicationCount);
    expect(completionPublications).toHaveLength(1);
    expect(JSON.parse(completionPublications[0]!.payload)).toMatchObject({
      phase: 'MATCH_COMPLETE',
      cleanupPreparedAt: expect.any(String),
    });

    acknowledgeLaneCommand(transport, LANE_ID, 'leave-competition', leaveCommand.commandId);

    await expect(finishing).resolves.toMatchObject({ success: true });
  });

  it('keeps a completed competition recoverable when a data-clear guard rejects cleanup', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    const beforeDataClear = vi.fn<() => void>(() => {
      throw new Error('Evidence hold is active');
    });

    const finishing = service.finishCompetition({ competitionId: COMPETITION_ID, beforeDataClear });
    const { command: finishCommand } = await waitForPublication(
      transport,
      competitionCommandTopic('finish-competition'),
    );
    acknowledgeCompetitionCommand(transport, 'finish-competition', finishCommand.commandId);

    await expect(finishing).rejects.toThrow('Evidence hold is active');
    expect(beforeDataClear).toHaveBeenCalledOnce();
    expect(transport.publications.some((entry) => entry.topic.endsWith('/leave-competition'))).toBe(false);
    expect(transport.publications.some((entry) => entry.options.retain && entry.payload === '')).toBe(false);
    const heldSnapshot = service.getSnapshot();
    expect(heldSnapshot).toMatchObject({
      activeCompetitionId: COMPETITION_ID,
      competitions: [expect.objectContaining({ phase: 'MATCH_COMPLETE' })],
    });
    expect(heldSnapshot.competitions[0]?.cleanupPreparedAt).toBeUndefined();

    beforeDataClear.mockImplementation(() => undefined);
    const retry = service.finishCompetition({ competitionId: COMPETITION_ID, beforeDataClear });
    const { command: leaveCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'leave-competition'),
    );
    acknowledgeLaneCommand(transport, LANE_ID, 'leave-competition', leaveCommand.commandId);

    await expect(retry).resolves.toMatchObject({ success: true });
    expect(beforeDataClear).toHaveBeenCalledTimes(2);
    expect(service.getSnapshot()).toMatchObject({ activeCompetitionId: null, competitions: [] });
  });

  it('does not save or clean up results when final Lane snapshots do not arrive after the finish command', async () => {
    vi.useFakeTimers();
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    const beforeCleanup = vi.fn().mockResolvedValue(true);

    const finishing = service.finishCompetition({ competitionId: COMPETITION_ID, beforeCleanup });
    const { command: finishCommand } = await waitForPublication(
      transport,
      competitionCommandTopic('finish-competition'),
    );
    acknowledgeCompetitionCommand(transport, 'finish-competition', finishCommand.commandId);

    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS);
    await expect(finishing).resolves.toMatchObject({
      success: false,
      lanes: [
        {
          laneId: LANE_ID,
          status: 'error',
          error: {
            code: 'MQTT_FINAL_SNAPSHOT_INCOMPLETE',
            message: expect.stringContaining('final competition state'),
          },
        },
      ],
    });
    expect(beforeCleanup).not.toHaveBeenCalled();
    expect(transport.publications.some((entry) => entry.topic.endsWith('/leave-competition'))).toBe(false);
    expect(transport.publications.some((entry) => entry.options.retain && entry.payload === '')).toBe(false);
    expect(service.getSnapshot()).toMatchObject({
      activeCompetitionId: COMPETITION_ID,
      competitions: [expect.objectContaining({ phase: 'NOT_STARTED' })],
      lastCommand: expect.objectContaining({ success: false }),
    });
  });

  it('rejects a final Lane score whose scoring mode differs from the competition', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    const beforeCleanup = vi.fn().mockResolvedValue(false);

    const finishing = service.finishCompetition({ competitionId: COMPETITION_ID, beforeCleanup });
    const { command: finishCommand } = await waitForPublication(
      transport,
      competitionCommandTopic('finish-competition'),
    );
    acknowledgeCompetitionCommand(transport, 'finish-competition', finishCommand.commandId);
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`,
      finalLaneState(finishCommand.commandId),
    );
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score`, {
      ...finalLaneScore(6000, finishCommand.commandId),
      acc: 'RING',
    });

    await expect(finishing).resolves.toMatchObject({
      success: false,
      lanes: [
        expect.objectContaining({
          laneId: LANE_ID,
          error: expect.objectContaining({ message: expect.stringContaining('scoring mode') }),
        }),
      ],
    });
    expect(beforeCleanup).not.toHaveBeenCalled();
  });

  it('keeps a completed competition recoverable when result publication is incomplete', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    const beforeCleanup = vi.fn().mockResolvedValue(false);

    const firstFinish = service.finishCompetition({ competitionId: COMPETITION_ID, beforeCleanup });
    const { command: finishCommand } = await waitForPublication(
      transport,
      competitionCommandTopic('finish-competition'),
    );
    acknowledgeCompetitionCommand(transport, 'finish-competition', finishCommand.commandId);
    emitFinalLaneSnapshots(transport, finishCommand.commandId);

    await expect(firstFinish).resolves.toMatchObject({ success: true });
    const completedStatePublication = transport.publications
      .filter((entry) => entry.topic === `saika/competition/${COMPETITION_ID}/state` && entry.payload !== '')
      .at(-1)!;
    transport.emitRawMessage(completedStatePublication.topic, Buffer.from(completedStatePublication.payload));

    expect(service.getSnapshot()).toMatchObject({
      activeCompetitionId: COMPETITION_ID,
      competitions: [expect.objectContaining({ phase: 'MATCH_COMPLETE' })],
    });
    expect(transport.publications.some((entry) => entry.topic.endsWith('/leave-competition'))).toBe(false);
    expect(transport.publications.some((entry) => entry.options.retain && entry.payload === '')).toBe(false);

    // A retry reads retained data and must recheck the FINISHED state and score together.
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score`,
      finalLaneScore(100, finishCommand.commandId, '77777777-7777-4777-8777-777777777777'),
    );
    await expect(service.finishCompetition({ competitionId: COMPETITION_ID, beforeCleanup })).resolves.toMatchObject({
      success: false,
      lanes: [{ status: 'error', error: { code: 'MQTT_FINAL_SNAPSHOT_INCOMPLETE' } }],
    });
    expect(beforeCleanup).toHaveBeenCalledOnce();
    expect(transport.publications.some((entry) => entry.topic.endsWith('/leave-competition'))).toBe(false);

    emitFinalLaneSnapshots(transport, finishCommand.commandId);
    beforeCleanup.mockResolvedValue(true);
    const retry = service.finishCompetition({ competitionId: COMPETITION_ID, beforeCleanup });
    const { command: leaveCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'leave-competition'),
    );
    acknowledgeLaneCommand(transport, LANE_ID, 'leave-competition', leaveCommand.commandId);

    await expect(retry).resolves.toMatchObject({ success: true });
    expect(transport.publications.filter((entry) => entry.topic.endsWith('/finish-competition'))).toHaveLength(1);
    expect(service.getSnapshot()).toMatchObject({ activeCompetitionId: null, competitions: [] });
  });

  it('resumes cleanup after restart without repeating completed result publication', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      competitionTypeName: '10m Beam Rifle 60 shots standing',
      discipline: 'BEAM_RIFLE_10M',
      roundName: 'Qualification',
      acc: 'DECIMAL',
      shotsPerSeries: 10,
      totalSeries: 6,
      totalShots: 60,
      laneIds: [LANE_ID],
      phase: 'MATCH_COMPLETE',
      startedAt: '2026-08-26T00:00:00.000Z',
      finishedAt: '2026-08-26T01:00:00.000Z',
      cleanupPreparedAt: '2026-08-26T01:00:01.000Z',
      publishedAt: '2026-08-26T01:00:01.000Z',
    });
    const beforeCleanup = vi.fn().mockResolvedValue(true);

    const retry = service.finishCompetition({ competitionId: COMPETITION_ID, beforeCleanup });
    const { command: leaveCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'leave-competition'),
    );
    transport.emitMessage(`saika/lane/${LANE_ID}/command/leave-competition/acknowledgement`, {
      commandId: leaveCommand.commandId,
      laneId: LANE_ID,
      status: 'error',
      error: { code: 'MQTT_NOT_IN_COMPETITION', message: 'Lane already left the competition' },
      acknowledgedAt: new Date().toISOString(),
    });

    await expect(retry).resolves.toMatchObject({ success: true });
    expect(beforeCleanup).not.toHaveBeenCalled();
    expect(service.getSnapshot()).toMatchObject({ activeCompetitionId: null, competitions: [] });
  });

  it('preserves competition state when a retained lane tombstone cannot be published', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    const beforeCleanup = vi.fn().mockResolvedValue(true);
    const finishing = service.finishCompetition({ competitionId: COMPETITION_ID, beforeCleanup });
    const { command: finishCommand } = await waitForPublication(
      transport,
      competitionCommandTopic('finish-competition'),
    );
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/command/finish-competition/acknowledgement/${LANE_ID}`, {
      commandId: finishCommand.commandId,
      laneId: LANE_ID,
      status: 'error',
      error: { code: 'COMPETITION_ALREADY_FINISHED', message: 'Competition is already finished' },
      acknowledgedAt: new Date().toISOString(),
    });
    emitFinalLaneSnapshots(transport, finishCommand.commandId);
    const { command: leaveCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'leave-competition'),
    );
    transport.publishErrorForTopic = (topic) =>
      topic.endsWith(`/lane/${LANE_ID}/score`) ? new Error('offline') : null;

    acknowledgeLaneCommand(transport, LANE_ID, 'leave-competition', leaveCommand.commandId);

    await expect(finishing).rejects.toThrow('Failed to clear 1 retained MQTT competition topic(s)');
    expect(service.getSnapshot()).toMatchObject({
      activeCompetitionId: COMPETITION_ID,
      competitions: [
        expect.objectContaining({
          competitionId: COMPETITION_ID,
          laneIds: [LANE_ID],
          cleanupPreparedAt: expect.any(String),
        }),
      ],
    });
    expect(beforeCleanup).toHaveBeenCalledOnce();
    expect(
      transport.publications.some(
        (entry) => entry.topic === `saika/competition/${COMPETITION_ID}/state` && entry.payload === '',
      ),
    ).toBe(false);

    transport.publishErrorForTopic = null;
    const retry = service.finishCompetition({ competitionId: COMPETITION_ID, beforeCleanup });
    const { command: retryLeaveCommand } = await waitForPublication(
      transport,
      laneCommandTopic(LANE_ID, 'leave-competition'),
      2,
    );
    transport.emitMessage(`saika/lane/${LANE_ID}/command/leave-competition/acknowledgement`, {
      commandId: retryLeaveCommand.commandId,
      laneId: LANE_ID,
      status: 'error',
      error: { code: 'MQTT_NOT_IN_COMPETITION', message: 'Lane already left the competition' },
      acknowledgedAt: new Date().toISOString(),
    });

    await expect(retry).resolves.toMatchObject({ success: true });
    expect(beforeCleanup).toHaveBeenCalledOnce();
    expect(
      transport.publications.some(
        (entry) => entry.topic === `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score` && entry.payload === '',
      ),
    ).toBe(true);
    expect(service.getSnapshot()).toMatchObject({ activeCompetitionId: null, competitions: [] });
  });

  it('cancels pending final snapshot waits immediately when disconnecting', async () => {
    const service = new DirectorMqttService(
      { directorId: 'director-test', commandTimeoutMs: 10_000, startDelayMs: 0, resubscribeRetryMs: 10 },
      { onStateChanged: vi.fn() },
      transport,
    );
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);

    const beforeCleanup = vi.fn().mockResolvedValue(true);
    const finishing = service.finishCompetition({ competitionId: COMPETITION_ID, beforeCleanup });
    const { command: finishCommand } = await waitForPublication(
      transport,
      competitionCommandTopic('finish-competition'),
    );
    acknowledgeCompetitionCommand(transport, 'finish-competition', finishCommand.commandId);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const disconnectResult = await Promise.race([
      service.disconnect().then(() => 'disconnected'),
      new Promise<string>((resolve) => setTimeout(() => resolve('timed-out'), 250)),
    ]);
    expect(disconnectResult).toBe('disconnected');

    await expect(finishing).resolves.toMatchObject({
      success: false,
      lanes: [
        expect.objectContaining({
          laneId: LANE_ID,
          status: 'error',
          error: expect.objectContaining({ code: 'MQTT_FINAL_SNAPSHOT_INCOMPLETE' }),
        }),
      ],
    });
  });
});
