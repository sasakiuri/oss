// SPDX-License-Identifier: Apache-2.0
import { CompetitionDefinitionPreconditions } from '@/main/modules/mqtt/application/CompetitionDefinitionPreconditions';
import { createFinalScriptStepPort } from '@/main/modules/mqtt/application/createFinalScriptStepPort';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeMqttTransport } from '../../../../../helpers/FakeMqttTransport';
import {
  LANE_ID,
  SECOND_LANE_ID,
  THIRD_LANE_ID,
  COMPETITION_ID,
  SESSION_ID,
  PARTICIPANT_ID,
  INTERRUPTION_ID,
  RECOVERY_RUN_ID,
  RECOVERY_DECISION_ID,
  activeTimedLaneState,
  completedTimedTargetState,
  COMMAND_TIMEOUT_MS,
  createService,
  createCompetitionGroup,
  startMatchCompetition,
  stopLane,
  laneCompetitionCommandTopic,
  waitForPublication,
  acknowledgeLaneCompetitionCommand,
  acknowledgeCompetitionCommand,
  competitionCommandTopic,
} from '../../../../../helpers/mqtt/directorMqttFixtures';

describe('DirectorMqttService Final commands', () => {
  const RUN_ID = RECOVERY_RUN_ID;
  const CHECKPOINT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const rulePackBinding = {
    definitionBinding: {
      protocolVersion: 1,
      compatibilityMode: 'REQUIRED',
      rulePack: { id: 'P25_FINAL', schemaVersion: 1, fingerprint: { algorithm: 'SHA-256', value: 'a'.repeat(64) } },
    },
  };
  let transport: FakeMqttTransport;

  beforeEach(() => {
    transport = new FakeMqttTransport();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function completeSeries(laneIds = [LANE_ID, SECOND_LANE_ID]) {
    for (const laneId of laneIds)
      transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${laneId}/state`, {
        ...activeTimedLaneState(laneId),
        phase: 'SERIES_COMPLETE',
      });
  }

  function clearLane(laneId: string) {
    transport.emitMessage(`saika/lane/${laneId}/safety/state`, {
      laneId,
      status: 'CLEAR',
      safetyStopId: null,
      reason: null,
      stoppedBy: null,
      stoppedAt: null,
      timerSnapshot: null,
      clearedBy: null,
      clearanceReason: null,
      clearedAt: null,
      publishedAt: new Date().toISOString(),
    });
  }

  function finalRequest() {
    return {
      workflow: 'FINAL_RECOVERY' as const,
      finalIncident: 'MALFUNCTION' as const,
      runId: RUN_ID,
      caseId: INTERRUPTION_ID,
      authorizationId: RECOVERY_DECISION_ID,
      competitionId: COMPETITION_ID,
      sessionId: SESSION_ID,
      participantId: PARTICIPANT_ID,
      rulePackFingerprint: 'a'.repeat(64),
      stageIndex: 1,
      seriesIndex: 0,
      recordedShots: 0,
      remedy: 'COMPLETE_REMAINING_SHOTS' as const,
      shotsToFire: 5,
      officialName: 'Jury',
      decidedAt: '2026-09-03T00:00:00.000Z',
      loadAt: '2026-09-03T00:01:00.000Z',
    };
  }

  function assignFinalist() {
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`, activeTimedLaneState(LANE_ID));
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/assignment`, {
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      athlete: { id: PARTICIPANT_ID, name: 'Finalist', startNumber: 1 },
      assignedAt: null,
      publishedAt: new Date().toISOString(),
    });
  }

  it('retires a Final competitor through its Lane after checking round, phase and membership', async () => {
    const qualification = createService(transport);
    await startMatchCompetition(qualification, transport);
    await expect(
      qualification.retireFinalist({
        competitionId: COMPETITION_ID,
        laneId: LANE_ID,
        checkpointId: CHECKPOINT_ID,
        rank: 8,
        afterShot: 12,
      }),
    ).rejects.toThrow(new Error('Only a Final competitor can be retired'));
    await qualification.disconnect();

    transport = new FakeMqttTransport();
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    const created = await createCompetitionGroup(service, COMPETITION_ID, 'BR60S', [LANE_ID, SECOND_LANE_ID]);
    await expect(
      service.retireFinalist({
        competitionId: COMPETITION_ID,
        laneId: LANE_ID,
        checkpointId: CHECKPOINT_ID,
        rank: 8,
        afterShot: 12,
      }),
    ).rejects.toThrow(
      new Error(`Cannot retire a finalist while competition ${COMPETITION_ID} is in phase NOT_STARTED`),
    );
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
      ...created,
      phase: 'MATCH',
      roundName: 'Final',
      publishedAt: new Date(Date.parse(created.publishedAt) + 1).toISOString(),
    });
    await expect(
      service.retireFinalist({
        competitionId: COMPETITION_ID,
        laneId: THIRD_LANE_ID,
        checkpointId: CHECKPOINT_ID,
        rank: 8,
        afterShot: 12,
      }),
    ).rejects.toThrow(new Error(`Lane ${THIRD_LANE_ID} is not joined to competition ${COMPETITION_ID}`));

    const retiring = service.retireFinalist({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      checkpointId: CHECKPOINT_ID,
      rank: 8,
      afterShot: 12,
    });
    const { command } = await waitForPublication(transport, laneCompetitionCommandTopic(LANE_ID, 'retire-finalist'));
    expect(command).toEqual({
      commandId: expect.any(String),
      issuedBy: 'director-test',
      issuerId: 'director-test',
      issuedAt: expect.any(String),
      checkpointId: CHECKPOINT_ID,
      rank: 8,
      afterShot: 12,
    });
    acknowledgeLaneCompetitionCommand(transport, LANE_ID, 'retire-finalist', { commandId: command.commandId });
    await expect(retiring).resolves.toMatchObject({ action: 'retire-finalist', success: true });
    await service.disconnect();
  });

  it.each([
    [0, 249_999],
    [0, 250_000],
    [1, 249_999],
    [1, 250_000],
  ])('checks the deadline of series %i after waiting %i ms in the cue queue', async (seriesIndex, delay) => {
    vi.useFakeTimers();
    const service = createService(transport);
    const position = { stageIndex: 1, seriesIndex };
    const first = seriesIndex === 0;
    await startMatchCompetition(service, transport, 'Final', {
      phase: first ? 'SIGHTING_COMPLETE' : 'MATCH',
      pendingTimer: {
        action: first ? 'start-match' : 'timer-started',
        timerScope: first ? 'STAGE' : 'SERIES',
        timerStartAt: new Date().toISOString(),
        timerDurationSeconds: 250,
        stageIndex: position.stageIndex,
        seriesIndex: first ? null : seriesIndex,
      },
    });
    const port = createFinalScriptStepPort(
      { competitionId: COMPETITION_ID, runId: RUN_ID, iteration: 0 },
      {
        mqttService: service,
        preconditions: new CompetitionDefinitionPreconditions({ get: vi.fn() }, (id) => service.getCompetition(id)),
        finalResultDeclarationService: { getStatus: vi.fn(), declare: vi.fn() },
      },
    );
    const topic = `saika/competition/${COMPETITION_ID}/cue`;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    transport.publishBarrierForTopic = (name) => (name === topic ? waiting : null);
    const clearing = service.clearCompetitionCue({ competitionId: COMPETITION_ID });
    const cue = {
      schemaVersion: 1,
      competitionId: COMPETITION_ID,
      runId: RUN_ID,
      cueId: RECOVERY_DECISION_ID,
      confirmationEntryId: INTERRUPTION_ID,
      branch: 'MAIN',
      iteration: 0,
      stepId: 'start',
      actor: 'CRO',
      kind: 'COMMAND',
      text: 'START',
      ruleReference: 'ISSF 6.17.2',
      effect: { type: 'OPEN_FIRING', purpose: 'MATCH' },
      publishedAt: new Date().toISOString(),
    } as const;
    const retry = port.publishCue(cue, {
      ...cue.effect,
      participantSelection: 'ALL_ACTIVE',
      target: { stageId: 'stage-1', ...position },
      durationSeconds: 250,
    });
    await vi.advanceTimersByTimeAsync(delay);
    release();
    await clearing;
    const [result] = await Promise.allSettled([retry]);
    expect(result).toEqual(
      delay === 250_000
        ? { status: 'rejected', reason: new Error('The pending series timer has expired') }
        : { status: 'fulfilled', value: undefined },
    );
    const retained = transport.publications.filter((entry) => entry.topic === topic && entry.payload);
    expect(retained.map(({ payload }) => JSON.parse(payload))).toEqual(delay === 250_000 ? [] : [cue]);
    await service.disconnect();
  });

  it('schedules a fresh start after a STOP that prevented the first series dispatch', async () => {
    vi.useFakeTimers();
    const service = createService(transport);
    await startMatchCompetition(service, transport, 'Final', {
      competitionTypeId: 'AR60_FINAL',
      competitionTypeName: '10m Air Rifle Final',
      discipline: 'AIR_RIFLE_10M',
      shotsPerSeries: 5,
      totalSeries: 16,
      totalShots: 24,
    });
    const advance = () =>
      service.advanceSeries({
        competitionId: COMPETITION_ID,
        stageIndex: 1,
        fromSeriesIndex: 0,
        nextSeriesTimer: { stageIndex: 1, seriesIndex: 1, durationSeconds: 250 },
      });
    const topic = competitionCommandTopic('advance-series');
    transport.publishBarrierForTopic = (name) => {
      if (name === `saika/competition/${COMPETITION_ID}/state`) {
        transport.publishBarrierForTopic = null;
        stopLane(transport, SECOND_LANE_ID);
      }
      return null;
    };
    await expect(advance()).rejects.toThrow(/safety STOP/i);
    expect(transport.publications.some((publication) => publication.topic === topic)).toBe(false);
    const cancelled = service.getSnapshot().competitions[0]!;
    await vi.advanceTimersByTimeAsync(10_000);
    clearLane(SECOND_LANE_ID);
    const now = Date.now();
    const retry = advance();
    const { command } = await waitForPublication(transport, topic);
    for (const laneId of [LANE_ID, SECOND_LANE_ID])
      acknowledgeCompetitionCommand(transport, 'advance-series', command.commandId, laneId);
    await expect(retry).resolves.toMatchObject({ success: true });
    await service.disconnect();
    expect(cancelled.pendingTimer).toBeUndefined();
    expect(Date.parse(String(command.timerStartAt))).toBeGreaterThanOrEqual(now);
  });

  it('keeps the original series deadline across a partial start and a Director restart', async () => {
    vi.useFakeTimers();
    const service = createService(transport);
    await startMatchCompetition(service, transport, 'Final', {
      competitionTypeId: 'AR60_FINAL',
      competitionTypeName: '10m Air Rifle Final',
      discipline: 'AIR_RIFLE_10M',
      shotsPerSeries: 5,
      totalSeries: 16,
      totalShots: 24,
    });
    const topic = competitionCommandTopic('advance-series');
    const first = service.advanceSeries({
      competitionId: COMPETITION_ID,
      stageIndex: 1,
      fromSeriesIndex: 0,
      nextSeriesTimer: { stageIndex: 1, seriesIndex: 1, durationSeconds: 250 },
    });
    const { command } = await waitForPublication(transport, topic);
    acknowledgeCompetitionCommand(transport, 'advance-series', command.commandId);
    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS);
    await expect(first).resolves.toMatchObject({
      success: false,
      lanes: [
        { laneId: LANE_ID, status: 'done' },
        { laneId: SECOND_LANE_ID, status: 'timeout' },
      ],
    });
    const retained = service.getSnapshot().competitions[0]!;
    await service.disconnect();

    // The second Lane persisted the destination but still needs StartNextSeries.
    await vi.advanceTimersByTimeAsync(10_000);
    transport = new FakeMqttTransport();
    const restarted = createService(transport);
    await restarted.connect('mqtt://localhost:1883');
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, retained);
    const retry = restarted.advanceSeries({
      competitionId: COMPETITION_ID,
      stageIndex: 1,
      fromSeriesIndex: 1,
      resumeOnly: true,
      nextSeriesTimer: { stageIndex: 1, seriesIndex: 1, durationSeconds: 300 },
    });
    const { command: retried } = await waitForPublication(transport, topic);
    for (const laneId of [LANE_ID, SECOND_LANE_ID])
      acknowledgeCompetitionCommand(transport, 'advance-series', retried.commandId, laneId);
    await expect(retry).resolves.toMatchObject({ success: true });
    const confirmed = restarted.getSnapshot().competitions[0]!;
    await restarted.disconnect();

    const timing = { timerStartAt: command.timerStartAt, timerDurationSeconds: 250 };
    expect(retried).toMatchObject({ ...timing, resumeOnly: true });
    const timer = { ...timing, timerScope: 'SERIES', stageIndex: 1, seriesIndex: 1 };
    expect(retained.pendingTimer).toEqual({ ...timer, action: 'timer-started' });
    expect(retained.activeTimer).toBeUndefined();
    expect(confirmed.activeTimer).toEqual(timer);
    expect(confirmed.pendingTimer).toBeUndefined();
  });

  it('starts a generic shoot-off only for at least two Lanes at a completed Final series', async () => {
    const service = createService(transport);
    await startMatchCompetition(service, transport, 'Final');
    const start = (laneIds: readonly string[]) =>
      service.startShootOff({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 2,
        timing: { type: 'GENERIC', durationSeconds: 50 },
        shotsPerLane: 1,
        eligibleLaneIds: laneIds,
      });

    await expect(start([LANE_ID, LANE_ID])).rejects.toThrow(
      new Error('A shoot-off requires at least two eligible Lanes'),
    );
    await expect(start([LANE_ID, THIRD_LANE_ID])).rejects.toThrow(
      new Error(`Lane ${THIRD_LANE_ID} is not joined to competition ${COMPETITION_ID}`),
    );
    completeSeries([LANE_ID]);
    await expect(start([LANE_ID, SECOND_LANE_ID])).rejects.toThrow(
      new Error(`Shoot-off Lanes are not at a completed Final series: ${SECOND_LANE_ID}`),
    );
    completeSeries();
    stopLane(transport, SECOND_LANE_ID);
    await expect(start([LANE_ID, SECOND_LANE_ID])).rejects.toThrow(
      new Error(`Cannot start a Final shoot-off; safety STOP is active on Lane(s): ${SECOND_LANE_ID}`),
    );
    clearLane(SECOND_LANE_ID);

    const now = Date.parse('2026-09-03T00:00:00.000Z');
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const starting = start([SECOND_LANE_ID, LANE_ID]);
    const { command } = await waitForPublication(transport, competitionCommandTopic('start-shoot-off'));
    expect(command).toEqual({
      commandId: expect.any(String),
      issuedBy: 'director-test',
      issuerId: 'director-test',
      issuedAt: expect.any(String),
      runId: RUN_ID,
      iteration: 2,
      timerStartAt: '2026-09-03T00:00:00.000Z',
      timerDurationSeconds: 50,
      shotsPerLane: 1,
      targetLaneIds: [SECOND_LANE_ID, LANE_ID],
    });
    for (const laneId of [LANE_ID, SECOND_LANE_ID])
      transport.emitMessage(`${competitionCommandTopic('start-shoot-off')}/acknowledgement/${laneId}`, {
        commandId: command.commandId,
        laneId,
        status: 'done',
        acknowledgedAt: new Date().toISOString(),
      });
    await expect(starting).resolves.toMatchObject({ action: 'start-shoot-off', success: true });
    await service.disconnect();
  });

  it('rejects a shoot-off outside a Final MATCH', async () => {
    const service = createService(transport);
    await startMatchCompetition(service, transport);
    await expect(
      service.startShootOff({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 1,
        timing: { type: 'GENERIC', durationSeconds: 50 },
        shotsPerLane: 1,
        eligibleLaneIds: [LANE_ID, SECOND_LANE_ID],
      }),
    ).rejects.toThrow(new Error('A shoot-off can only be started for a Final'));
    await expect(
      service.stopShootOff({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 1,
        eligibleLaneIds: [LANE_ID, SECOND_LANE_ID],
      }),
    ).rejects.toThrow(new Error('A shoot-off can only be stopped for a Final'));
    await service.disconnect();

    transport = new FakeMqttTransport();
    const idle = createService(transport);
    await idle.connect('mqtt://localhost:1883');
    await createCompetitionGroup(idle, COMPETITION_ID, 'BR60S', [LANE_ID, SECOND_LANE_ID]);
    await expect(
      idle.stopShootOff({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 1,
        eligibleLaneIds: [LANE_ID, SECOND_LANE_ID],
      }),
    ).rejects.toThrow(
      new Error(`Cannot stop a Final shoot-off while competition ${COMPETITION_ID} is in phase NOT_STARTED`),
    );
    await idle.disconnect();
  });

  it('starts a timed shoot-off at the latest LOAD boundary and refuses Lanes with an active sequence', async () => {
    const service = createService(transport);
    await startMatchCompetition(service, transport, 'Final');
    completeSeries();
    const timing = {
      type: 'TIMED_TARGET' as const,
      programId: 'P25_FINAL_SHOOT_OFF',
      participantExecution: 'SIMULTANEOUS' as const,
    };
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${SECOND_LANE_ID}/timed-target/state`, {
      ...completedTimedTargetState(SECOND_LANE_ID, '2026-09-03T00:00:20.000Z'),
      phase: 'FIRING',
      publishedAt: '2026-09-02T23:56:00.000Z',
      signal: 'GREEN',
      shotWindowOpen: true,
      exposureIndex: 0,
      nextTransitionAt: '2026-09-02T23:59:07.000Z',
      terminalReason: null,
    });
    await expect(
      service.startShootOff({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 1,
        timing,
        shotsPerLane: 5,
        eligibleLaneIds: [LANE_ID, SECOND_LANE_ID],
      }),
    ).rejects.toThrow(new Error(`A timed target sequence is already active on shoot-off Lane(s): ${SECOND_LANE_ID}`));
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${SECOND_LANE_ID}/timed-target/state`,
      completedTimedTargetState(SECOND_LANE_ID, '2026-09-03T00:00:20.000Z'),
    );
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-03T00:00:00.000Z'));

    const starting = service.startShootOff({
      competitionId: COMPETITION_ID,
      runId: RUN_ID,
      iteration: 1,
      timing,
      shotsPerLane: 5,
      eligibleLaneIds: [LANE_ID, SECOND_LANE_ID],
    });
    const { command } = await waitForPublication(transport, competitionCommandTopic('start-shoot-off'));
    expect(command).toMatchObject({
      timerStartAt: '2026-09-03T00:00:20.000Z',
      timedTarget: { programId: 'P25_FINAL_SHOOT_OFF', participantExecution: 'SIMULTANEOUS' },
      shotsPerLane: 5,
      targetLaneIds: [LANE_ID, SECOND_LANE_ID],
    });
    expect(command).not.toHaveProperty('timerDurationSeconds');
    await expect(starting).resolves.toMatchObject({ success: false });
    await service.disconnect();
  });

  it('stops a shoot-off on its eligible Lanes', async () => {
    const service = createService(transport);
    await startMatchCompetition(service, transport, 'Final');
    await expect(
      service.stopShootOff({ competitionId: COMPETITION_ID, runId: RUN_ID, iteration: 1, eligibleLaneIds: [LANE_ID] }),
    ).rejects.toThrow(new Error('A shoot-off requires at least two eligible Lanes'));

    const stopping = service.stopShootOff({
      competitionId: COMPETITION_ID,
      runId: RUN_ID,
      iteration: 3,
      eligibleLaneIds: [LANE_ID, SECOND_LANE_ID, LANE_ID],
    });
    const { command } = await waitForPublication(transport, competitionCommandTopic('stop-shoot-off'));
    expect(command).toEqual({
      commandId: expect.any(String),
      issuedBy: 'director-test',
      issuerId: 'director-test',
      issuedAt: expect.any(String),
      runId: RUN_ID,
      iteration: 3,
      targetLaneIds: [LANE_ID, SECOND_LANE_ID],
    });
    for (const laneId of [LANE_ID, SECOND_LANE_ID])
      transport.emitMessage(`${competitionCommandTopic('stop-shoot-off')}/acknowledgement/${laneId}`, {
        commandId: command.commandId,
        laneId,
        status: 'done',
        acknowledgedAt: new Date().toISOString(),
      });
    await expect(stopping).resolves.toMatchObject({ action: 'stop-shoot-off', success: true });
    await service.disconnect();
  });

  it('describes the Final firing context only for an assigned finalist with an exact Rule Pack binding', async () => {
    const qualification = createService(transport);
    await startMatchCompetition(qualification, transport);
    expect(() => qualification.getFinalFiringContext({ competitionId: COMPETITION_ID, laneId: LANE_ID })).toThrow(
      new Error('Final recovery requires a Final competition'),
    );
    await qualification.disconnect();

    transport = new FakeMqttTransport();
    const service = createService(transport);
    await startMatchCompetition(service, transport, 'Final', rulePackBinding);
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`, activeTimedLaneState(LANE_ID));
    expect(() => service.getFinalFiringContext({ competitionId: COMPETITION_ID, laneId: LANE_ID })).toThrow(
      new Error('Current finalist, scored series and exact Rule Pack binding are required'),
    );
    assignFinalist();
    expect(service.getFinalFiringContext({ competitionId: COMPETITION_ID, laneId: LANE_ID })).toEqual({
      sessionId: SESSION_ID,
      participantId: PARTICIPANT_ID,
      rulePackFingerprint: 'a'.repeat(64),
      stageIndex: 1,
      seriesIndex: 0,
      recordedShots: 0,
      seriesShotLimit: 5,
    });
    await service.disconnect();
  });

  it('starts Final recovery firing on a clear Lane and returns the evidence the Lane acknowledged', async () => {
    const service = createService(transport);
    await startMatchCompetition(service, transport, 'Final', rulePackBinding);
    assignFinalist();
    clearLane(LANE_ID);
    const request = finalRequest();
    await expect(
      service.executeFinalFiring({
        laneId: LANE_ID,
        request: { ...request, workflow: 'OTHER' as never },
        operation: 'READ',
      }),
    ).rejects.toThrow(new Error('Final firing workflow is required'));
    const evidence = {
      request,
      status: 'RUNNING',
      terminalReason: null,
      captureIssues: [],
      startedAt: '2026-09-03T00:01:00.000Z',
      targetProfileId: null,
      shots: [],
    };

    const starting = service.executeFinalFiring({ laneId: LANE_ID, request, operation: 'START' });
    const topic = laneCompetitionCommandTopic(LANE_ID, 'start-malfunction-firing');
    const { command } = await waitForPublication(transport, topic);
    expect(command).toEqual({
      commandId: expect.any(String),
      issuedBy: 'director-test',
      issuerId: 'director-test',
      issuedAt: expect.any(String),
      request,
    });
    acknowledgeLaneCompetitionCommand(transport, LANE_ID, 'start-malfunction-firing', {
      commandId: command.commandId,
      data: { evidence },
    });
    await expect(starting).resolves.toEqual(evidence);

    const rejected = service.executeFinalFiring({ laneId: LANE_ID, request, operation: 'START' });
    const second = await waitForPublication(transport, topic, 2);
    acknowledgeLaneCompetitionCommand(transport, LANE_ID, 'start-malfunction-firing', {
      commandId: second.command.commandId,
      status: 'error',
      error: { code: 'RUN_ACTIVE', message: 'Recovery run already active' },
    });
    await expect(rejected).rejects.toThrow(new Error('Recovery run already active'));

    await expect(service.executeFinalFiring({ laneId: LANE_ID, request, operation: 'START' })).rejects.toThrow(
      new Error('Final firing was not acknowledged; read or retry the same run'),
    );
    await service.disconnect();
  });

  it('runs Final commands behind an earlier operation on the same competition', async () => {
    vi.useFakeTimers();
    const service = createService(transport);
    await startMatchCompetition(service, transport, 'Final');
    const first = service.cancelTimedTarget({
      competitionId: COMPETITION_ID,
      sequenceId: '99999999-9999-4999-8999-999999999991',
      reason: 'Hold',
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(
      transport.publications.filter((entry) => entry.topic === competitionCommandTopic('cancel-timed-target')),
    ).toHaveLength(1);

    const retiring = service.retireFinalist({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      checkpointId: CHECKPOINT_ID,
      rank: 8,
      afterShot: 12,
    });
    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS - 1);
    const topic = laneCompetitionCommandTopic(LANE_ID, 'retire-finalist');
    expect(transport.publications.some((entry) => entry.topic === topic)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await first;
    expect(transport.publications.filter((entry) => entry.topic === topic)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS);
    await expect(retiring).resolves.toMatchObject({ action: 'retire-finalist' });
    await service.disconnect();
  });
});
