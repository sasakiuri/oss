// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectorMqttService } from '@/main/modules/mqtt/application/DirectorMqttService';
import type { DirectorMqttCallbacks } from '@/main/modules/mqtt/application/DirectorMqttTypes';
import { TimedTargetReadinessPolicy } from '@/main/modules/mqtt/domain/TimedTargetReadinessPolicy';
import { FakeMqttTransport } from '../../../../../helpers/FakeMqttTransport';
import {
  LANE_ID,
  COMPETITION_ID,
  INTERRUPTION_ID,
  RECOVERY_RUN_ID,
  RECOVERY_DECISION_ID,
  completedTimedTargetState,
  pausedQualificationLaneState,
  qualificationRecoveryState,
  qualificationRecoveryShot,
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

  it('starts an isolated Qualification recovery only from the matching paused Lane snapshot', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-03T00:00:00.000Z'));
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    const created = await createCompetition(service);
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
      ...created,
      phase: 'MATCH',
      startedAt: '2026-09-02T23:50:00.000Z',
      publishedAt: '2026-09-03T00:00:01.000Z',
    });
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`, pausedQualificationLaneState());
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/timed-target/state`,
      completedTimedTargetState(LANE_ID, '2026-09-03T00:00:20.000Z'),
    );

    const recoveryInput = {
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      runId: RECOVERY_RUN_ID,
      decisionId: RECOVERY_DECISION_ID,
      interruptionId: INTERRUPTION_ID,
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'P25_MATCH_PRECISION_300',
      expectedSeriesShotLimit: 5,
      expectedRecordedShots: 2,
      authorization: qualificationRecoveryState().authorization,
      officialName: 'Jury Member',
      decisionRuleReference: 'ISSF 8.8.1.4(a)',
      decidedAt: '2026-09-02T23:59:00.000Z',
    };
    service.setTimedTargetReadinessPolicy(
      new TimedTargetReadinessPolicy(() => ({
        windowEnforcement: 'REQUIRED',
        boundedShotTiming: 'ADVISORY',
        physicalSignals: 'DISABLED',
      })),
    );
    const publicationCount = transport.publications.length;
    await expect(service.startQualificationRecovery(recoveryInput)).rejects.toThrow('Timed target readiness');
    expect(transport.publications).toHaveLength(publicationCount);
    service.setTimedTargetReadinessPolicy(new TimedTargetReadinessPolicy());
    const starting = service.startQualificationRecovery(recoveryInput);
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/start-qualification-recovery'))).toBe(true),
    );
    const publication = transport.publications.find((entry) => entry.topic.endsWith('/start-qualification-recovery'))!;
    const command = JSON.parse(publication.payload) as { commandId: string; loadAt: string; issuedBy: string };
    expect(publication.topic).toBe(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/start-qualification-recovery`,
    );
    expect(command).toMatchObject({ loadAt: '2026-09-03T00:00:20.000Z', issuedBy: 'Jury Member' });
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/start-qualification-recovery/acknowledgement`,
      {
        commandId: command.commandId,
        laneId: LANE_ID,
        status: 'done',
        acknowledgedAt: '2026-09-03T00:00:01.000Z',
      },
    );

    await expect(starting).resolves.toMatchObject({ success: true, action: 'start-qualification-recovery' });
    now.mockRestore();
  });

  it('rejects a Qualification recovery when the decision snapshot no longer matches Lane shots', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    const created = await createCompetition(service);
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
      ...created,
      phase: 'MATCH',
      publishedAt: new Date(Date.parse(created.publishedAt) + 1).toISOString(),
    });
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`, pausedQualificationLaneState(3));

    await expect(
      service.startQualificationRecovery({
        competitionId: COMPETITION_ID,
        laneId: LANE_ID,
        runId: RECOVERY_RUN_ID,
        decisionId: RECOVERY_DECISION_ID,
        interruptionId: INTERRUPTION_ID,
        stageIndex: 1,
        seriesIndex: 0,
        expectedMatchProgramId: 'P25_MATCH_PRECISION_300',
        expectedSeriesShotLimit: 5,
        expectedRecordedShots: 2,
        authorization: qualificationRecoveryState().authorization,
        officialName: 'Jury Member',
        decisionRuleReference: 'ISSF 8.8.1.4(a)',
        decidedAt: '2026-09-02T23:59:00.000Z',
      }),
    ).rejects.toThrow('does not match Lane 3');
    expect(transport.publications.some((entry) => entry.topic.endsWith('/start-qualification-recovery'))).toBe(false);
  });

  it('rechecks a queued recovery against the latest Lane state after an interruption command completes', async () => {
    const service = new DirectorMqttService(
      { directorId: 'director-test', commandTimeoutMs: 10_000, startDelayMs: 0 },
      {},
      transport,
    );
    await service.connect('mqtt://localhost:1883');
    const created = await createCompetition(service);
    transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
      ...created,
      phase: 'MATCH',
      publishedAt: new Date(Date.parse(created.publishedAt) + 1).toISOString(),
    });
    const laneTopic = `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`;
    transport.emitMessage(laneTopic, pausedQualificationLaneState());

    const pausing = service.pauseLaneTimer({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      interruptionId: INTERRUPTION_ID,
    });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/pause-timer'))).toBe(true),
    );
    const pause = transport.publications.find((entry) => entry.topic.endsWith('/pause-timer'))!;
    const pauseCommand = JSON.parse(pause.payload) as { commandId: string };
    const recovery = service.startQualificationRecovery({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      runId: RECOVERY_RUN_ID,
      decisionId: RECOVERY_DECISION_ID,
      interruptionId: INTERRUPTION_ID,
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'P25_MATCH_PRECISION_300',
      expectedSeriesShotLimit: 5,
      expectedRecordedShots: 2,
      authorization: qualificationRecoveryState().authorization,
      officialName: 'Jury Member',
      decisionRuleReference: 'ISSF 8.8.1.4(a)',
      decidedAt: '2026-09-02T23:59:00.000Z',
    });
    await Promise.all([
      expect(recovery).rejects.toThrow('does not match Lane 3'),
      (async () => {
        await Promise.resolve();
        expect(transport.publications.some((entry) => entry.topic.endsWith('/start-qualification-recovery'))).toBe(
          false,
        );
        transport.emitMessage(laneTopic, pausedQualificationLaneState(3));
        transport.emitMessage(`${pause.topic}/acknowledgement`, {
          commandId: pauseCommand.commandId,
          laneId: LANE_ID,
          status: 'done',
          acknowledgedAt: new Date().toISOString(),
        });
        await expect(pausing).resolves.toMatchObject({ success: true });
      })(),
    ]);
    expect(transport.publications.some((entry) => entry.topic.endsWith('/start-qualification-recovery'))).toBe(false);

    // A failed recovery releases the same queue for subsequent controls.
    const resuming = service.resumeLaneMatch({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      interruptionId: INTERRUPTION_ID,
    });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/resume-match'))).toBe(true),
    );
    const resume = transport.publications.find((entry) => entry.topic.endsWith('/resume-match'))!;
    transport.emitMessage(`${resume.topic}/acknowledgement`, {
      commandId: (JSON.parse(resume.payload) as { commandId: string }).commandId,
      laneId: LANE_ID,
      status: 'done',
      acknowledgedAt: new Date().toISOString(),
    });
    await expect(resuming).resolves.toMatchObject({ success: true });
  });

  it('projects retained recovery state and forwards every isolated recovery shot delivery', async () => {
    const onQualificationRecoveryStateObserved =
      vi.fn<NonNullable<DirectorMqttCallbacks['onQualificationRecoveryStateObserved']>>();
    const onQualificationRecoveryShotObserved =
      vi.fn<NonNullable<DirectorMqttCallbacks['onQualificationRecoveryShotObserved']>>();
    const service = createService(transport, vi.fn(), {
      onQualificationRecoveryStateObserved,
      onQualificationRecoveryShotObserved,
    });
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    const stateTopic = `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/qualification-recovery/state`;
    const shotTopic = `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/qualification-recovery/shot`;
    const state = qualificationRecoveryState();
    const shot = qualificationRecoveryShot();

    transport.emitMessage(stateTopic, state);
    transport.emitMessage(shotTopic, shot);
    transport.emitMessage(shotTopic, shot);

    expect(service.getSnapshot().lanes[0]).toMatchObject({
      laneId: LANE_ID,
      qualificationRecoveryState: { runId: RECOVERY_RUN_ID, status: 'RUNNING' },
      lastQualificationRecoveryShot: { shotId: shot.shotId, runId: RECOVERY_RUN_ID },
    });
    expect(onQualificationRecoveryStateObserved).toHaveBeenCalledOnce();
    expect(onQualificationRecoveryStateObserved).toHaveBeenCalledWith(state, JSON.stringify(state));
    expect(onQualificationRecoveryShotObserved).toHaveBeenCalledTimes(2);
    expect(onQualificationRecoveryShotObserved).toHaveBeenLastCalledWith(shot, JSON.stringify(shot));

    transport.emitRawMessage(stateTopic, Buffer.alloc(0));
    expect(service.getSnapshot().lanes[0]?.qualificationRecoveryState).toBeNull();
    expect(onQualificationRecoveryStateObserved).toHaveBeenCalledOnce();
  });

  it('cancels a Qualification recovery through its Lane-addressed command', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/qualification-recovery/state`,
      qualificationRecoveryState(),
    );

    const cancelling = service.cancelQualificationRecovery({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      runId: RECOVERY_RUN_ID,
      reason: 'Jury cancelled the recovery run',
    });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/cancel-qualification-recovery'))).toBe(true),
    );
    const publication = transport.publications.find((entry) => entry.topic.endsWith('/cancel-qualification-recovery'))!;
    const command = JSON.parse(publication.payload) as { commandId: string; runId: string; reason: string };
    expect(command).toMatchObject({
      runId: RECOVERY_RUN_ID,
      reason: 'Jury cancelled the recovery run',
    });
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/cancel-qualification-recovery/acknowledgement`,
      {
        commandId: command.commandId,
        laneId: LANE_ID,
        status: 'done',
        acknowledgedAt: '2026-09-03T00:00:03.000Z',
      },
    );

    await expect(cancelling).resolves.toMatchObject({ success: true, action: 'cancel-qualification-recovery' });
  });

  it('applies a completed Qualification recovery through a distinct Lane-addressed command', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/qualification-recovery/state`,
      qualificationRecoveryState('COMPLETED'),
    );

    const applying = service.applyQualificationRecovery({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      runId: RECOVERY_RUN_ID,
      appliedBy: 'Jury Member B',
      statement: 'The completed recovery evidence was checked and may be scored.',
      appliedAt: '2026-09-03T00:03:01.000Z',
    });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/apply-qualification-recovery'))).toBe(true),
    );
    const publication = transport.publications.find((entry) => entry.topic.endsWith('/apply-qualification-recovery'))!;
    const command = JSON.parse(publication.payload) as {
      commandId: string;
      runId: string;
      appliedBy: string;
      statement: string;
      appliedAt: string;
      issuedBy: string;
    };
    expect(publication.topic).toBe(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/apply-qualification-recovery`,
    );
    expect(command).toMatchObject({
      runId: RECOVERY_RUN_ID,
      appliedBy: 'Jury Member B',
      statement: 'The completed recovery evidence was checked and may be scored.',
      appliedAt: '2026-09-03T00:03:01.000Z',
      issuedBy: 'Jury Member B',
    });
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/apply-qualification-recovery/acknowledgement`,
      {
        commandId: command.commandId,
        laneId: LANE_ID,
        status: 'done',
        acknowledgedAt: '2026-09-03T00:03:02.000Z',
      },
    );

    await expect(applying).resolves.toMatchObject({ success: true, action: 'apply-qualification-recovery' });
  });

  it('does not publish score application before the recovery firing window completes', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/qualification-recovery/state`,
      qualificationRecoveryState('RUNNING'),
    );

    await expect(
      service.applyQualificationRecovery({
        competitionId: COMPETITION_ID,
        laneId: LANE_ID,
        runId: RECOVERY_RUN_ID,
        appliedBy: 'Jury Member B',
        statement: 'Premature application attempt.',
        appliedAt: '2026-09-03T00:01:00.000Z',
      }),
    ).rejects.toThrow('is not completed');
    expect(transport.publications.some((entry) => entry.topic.endsWith('/apply-qualification-recovery'))).toBe(false);
  });

  it('settles a full recorded Qualification series through a distinct no-fire command', async () => {
    const service = createService(transport);
    await service.connect('mqtt://localhost:1883');
    await createCompetition(service);

    const settling = service.settleQualificationRecovery({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      decisionId: '88888888-8888-4888-8888-888888888888',
      interruptionId: '99999999-9999-4999-8999-999999999999',
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
      expectedSeriesShotLimit: 5,
      expectedRecordedShots: 5,
      treatment: 'KEEP_RECORDED_SERIES',
      decisionOfficialName: 'Jury Member A',
      decisionRuleReference: 'ISSF 8.8.1(c-d)',
      decidedAt: '2026-09-03T00:02:00.000Z',
      appliedBy: 'Jury Member B',
      statement: 'The full recorded series was checked and retained.',
      appliedAt: '2026-09-03T00:03:01.000Z',
    });
    await vi.waitFor(() =>
      expect(transport.publications.some((entry) => entry.topic.endsWith('/settle-qualification-recovery'))).toBe(true),
    );
    const publication = transport.publications.find((entry) => entry.topic.endsWith('/settle-qualification-recovery'))!;
    const command = JSON.parse(publication.payload) as { commandId: string; decisionId: string; issuedBy: string };
    expect(publication.topic).toBe(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/settle-qualification-recovery`,
    );
    expect(command).toMatchObject({
      decisionId: '88888888-8888-4888-8888-888888888888',
      issuedBy: 'Jury Member B',
      expectedRecordedShots: 5,
      treatment: 'KEEP_RECORDED_SERIES',
    });
    transport.emitMessage(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/command/settle-qualification-recovery/acknowledgement`,
      {
        commandId: command.commandId,
        laneId: LANE_ID,
        status: 'done',
        acknowledgedAt: '2026-09-03T00:03:02.000Z',
      },
    );

    await expect(settling).resolves.toMatchObject({ success: true, action: 'settle-qualification-recovery' });
  });
});
