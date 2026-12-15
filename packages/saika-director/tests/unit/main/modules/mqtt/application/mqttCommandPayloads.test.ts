// SPDX-License-Identifier: MIT
import { MQTT_COMMAND_ACTIONS, MQTT_COMMAND_SCHEMAS, type MqttCommandAction } from '@sasakiuri/saika-protocol/commands';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompetitionMembershipCommands } from '@/main/modules/mqtt/application/CompetitionMembershipCommands';
import { CompetitionTimerCommands } from '@/main/modules/mqtt/application/CompetitionTimerCommands';
import { createDirectorCommandPort } from '@/main/modules/mqtt/application/DirectorCommandPort';
import { DirectorMqttService } from '@/main/modules/mqtt/application/DirectorMqttService';
import {
  EMPTY_COMPETITION_LANE_DATA,
  type CommandExecutionResult,
  type DirectorLaneSnapshot,
} from '@/main/modules/mqtt/application/DirectorMqttTypes';
import { FinalCompetitionCommands } from '@/main/modules/mqtt/application/FinalCompetitionCommands';
import type { PublishCommandOptions } from '@/main/modules/mqtt/application/MqttCommandDispatcher';
import { QualificationRecoveryCommands } from '@/main/modules/mqtt/application/QualificationRecoveryCommands';
import { RangeInterruptionCommands } from '@/main/modules/mqtt/application/RangeInterruptionCommands';
import { RangeSafetyCommands } from '@/main/modules/mqtt/application/RangeSafetyCommands';
import { ReserveLaneTransferCommands } from '@/main/modules/mqtt/application/ReserveLaneTransferCommands';
import { TimedTargetCommands } from '@/main/modules/mqtt/application/TimedTargetCommands';

import { FakeMqttTransport } from '../../../../../helpers/FakeMqttTransport';

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const LANE_1 = '22222222-2222-4222-8222-222222222222';
const LANE_2 = '33333333-3333-4333-8333-333333333333';
const INTERRUPTION_ID = '44444444-4444-4444-8444-444444444444';
const RUN_ID = '55555555-5555-4555-8555-555555555555';
const DECISION_ID = '66666666-6666-4666-8666-666666666666';
const SEQUENCE_ID = '77777777-7777-4777-8777-777777777777';
const SAFETY_STOP_ID = '88888888-8888-4888-8888-888888888888';
const TRANSFER_ID = '99999999-9999-4999-8999-999999999999';
const SESSION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FINGERPRINT = 'f'.repeat(64);
const NOW = '2026-09-10T00:00:00.000Z';

function competition(patch: Partial<CompetitionStatePayload> = {}): CompetitionStatePayload {
  return {
    competitionId: COMPETITION_ID,
    competitionTypeId: 'P25',
    competitionTypeName: '25m Pistol',
    discipline: 'PISTOL_25M',
    roundName: 'Qualification',
    acc: 'RING',
    shotsPerSeries: 5,
    totalSeries: 6,
    totalShots: 30,
    laneIds: [LANE_1, LANE_2],
    phase: 'MATCH',
    startedAt: null,
    finishedAt: null,
    publishedAt: NOW,
    definitionBinding: {
      protocolVersion: 1,
      compatibilityMode: 'ADVISORY',
      rulePack: { id: 'pack', version: '1', fingerprint: { algorithm: 'SHA-256', value: FINGERPRINT } },
    },
    ...patch,
  } as CompetitionStatePayload;
}

function lane(patch: Partial<DirectorLaneSnapshot> = {}): DirectorLaneSnapshot {
  return {
    laneId: LANE_1,
    laneAlias: 'Lane 1',
    hardware: null,
    safetyState: null,
    rangeOfficerRequest: null,
    qualificationMalfunctionSignal: null,
    estComplaintSignal: null,
    lastRawShot: null,
    lastSeenAt: NOW,
    ...EMPTY_COMPETITION_LANE_DATA,
    ...patch,
  };
}

/** Records each command exactly as the dispatcher publishes it and acknowledges it on every expected Lane. */
function recordingPort(sent: string[], data?: Record<string, unknown>) {
  return createDirectorCommandPort('director-a', async (options: PublishCommandOptions) => {
    sent.push(`${options.action} ${options.topic} ${JSON.stringify(options.payload)}`);
    return {
      commandId: options.payload.commandId,
      action: options.action,
      success: true,
      lanes: options.expectedLaneIds.map((laneId) => ({ laneId, status: 'done' as const, ...(data ? { data } : {}) })),
    } satisfies CommandExecutionResult;
  });
}

function registry(state: CompetitionStatePayload, laneSnapshot: DirectorLaneSnapshot = lane()) {
  return {
    requireCompetition: () => state,
    requireCompetitionPhase: () => state,
    requireCompetitionLane: () => undefined,
    getLane: () => laneSnapshot,
    assertConnected: () => undefined,
    assertSafetyCleared: () => undefined,
    assertTimedCommandReadiness: () => undefined,
    assertTimedTargetReadiness: () => undefined,
    assertPhaseStartAllowed: () => undefined,
    assertLanesAvailableForCompetition: () => undefined,
    updateCompetitionState: (current: CompetitionStatePayload, patch: Partial<CompetitionStatePayload>) => ({
      ...current,
      ...patch,
    }),
    publishCompetitionState: async () => undefined,
    retainCompetitionState: async () => undefined,
    activate: () => undefined,
  };
}

const ignore = () => undefined;
const deadlines = { clear: ignore, restore: ignore };

const malfunctionRequest = {
  workflow: 'FINAL_RECOVERY' as const,
  finalIncident: 'MALFUNCTION' as const,
  runId: RUN_ID,
  competitionId: COMPETITION_ID,
  caseId: DECISION_ID,
  authorizationId: SEQUENCE_ID,
  participantId: 'participant-1',
  sessionId: SESSION_ID,
  rulePackFingerprint: FINGERPRINT,
  stageIndex: 1,
  seriesIndex: 2,
  recordedShots: 3,
  remedy: 'COMPLETE_REMAINING_SHOTS' as const,
  shotsToFire: 2,
  officialName: 'Jury A',
  decidedAt: NOW,
  loadAt: NOW,
};

describe('MQTT command payloads', () => {
  let sequence = 0;

  beforeEach(() => {
    sequence = 0;
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) });
    vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(
      () =>
        `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}` as `${string}-${string}-${string}-${string}-${string}`,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps the exact bytes Director publishes for every command action', async () => {
    const sent: string[] = [];
    const outcome = async (label: string, operation: () => Promise<unknown>) => {
      try {
        await operation();
      } catch (error) {
        sent.push(`${label} rejected: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      }
    };

    const notStarted = competition({ phase: 'NOT_STARTED', laneIds: [LANE_1] });
    const membership = new CompetitionMembershipCommands(recordingPort(sent), registry(notStarted), {
      clearCompetitionShotHistory: ignore,
      onResult: ignore,
    });
    await outcome('join', () => membership.joinCompetition({ competitionId: COMPETITION_ID, laneIds: [LANE_2] }));
    await outcome('leave', () => membership.leaveCompetition({ competitionId: COMPETITION_ID, laneIds: [LANE_1] }));
    await outcome('assign', () =>
      membership.assignAthlete({
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        // As the IPC input schema delivers it: in AthleteSchema order.
        athlete: {
          startNumber: 7,
          id: 'participant-1',
          name: 'Athlete One',
          teamName: 'Team A',
        },
      }),
    );
    await outcome('assign none', () =>
      membership.assignAthlete({ competitionId: COMPETITION_ID, laneId: LANE_1, athlete: null }),
    );
    await outcome('reset', () =>
      membership.resetSession({ competitionId: COMPETITION_ID, laneId: LANE_1, reason: 'Wrong athlete' }),
    );
    await outcome('reset without reason', () =>
      membership.resetSession({ competitionId: COMPETITION_ID, laneId: LANE_1 }),
    );

    const timers = (state: CompetitionStatePayload) =>
      new CompetitionTimerCommands(recordingPort(sent), registry(state), { deadlines, onFiringBoundary: ignore }, 3000);
    await outcome('sighting', () =>
      timers(competition({ phase: 'NOT_STARTED' })).startSighting({
        competitionId: COMPETITION_ID,
        durationSeconds: 900,
      }),
    );
    await outcome('targeted sighting', () =>
      timers(
        competition({
          phase: 'SIGHTING',
          startedAt: NOW,
          activeTimer: {
            timerScope: 'STAGE',
            timerStartAt: NOW,
            timerDurationSeconds: 900,
            stageIndex: 0,
            seriesIndex: null,
          },
        }),
      ).startSighting({ competitionId: COMPETITION_ID, durationSeconds: 900, targetLaneIds: [LANE_2] }),
    );
    await outcome('end sighting', () =>
      timers(competition({ phase: 'SIGHTING' })).endSighting({ competitionId: COMPETITION_ID }),
    );
    await outcome('match', () =>
      timers(competition({ phase: 'SIGHTING_COMPLETE' })).startMatch({
        competitionId: COMPETITION_ID,
        durationSeconds: 4500,
      }),
    );
    await outcome('armed match', () =>
      timers(competition({ phase: 'SIGHTING_COMPLETE' })).startMatch({ competitionId: COMPETITION_ID }),
    );
    await outcome('advance', () =>
      timers(competition()).advanceSeries({
        competitionId: COMPETITION_ID,
        stageIndex: 1,
        fromSeriesIndex: 0,
        nextSeriesTimer: {
          durationSeconds: 150,
          stageIndex: 1,
          seriesIndex: 1,
        },
      }),
    );
    await outcome('resume series', () =>
      timers(competition()).advanceSeries({
        competitionId: COMPETITION_ID,
        stageIndex: 1,
        fromSeriesIndex: 2,
        resumeOnly: true,
      }),
    );
    await outcome('stop timer', () =>
      timers(
        competition({
          activeTimer: {
            timerScope: 'SERIES',
            timerStartAt: NOW,
            timerDurationSeconds: 150,
            stageIndex: 1,
            seriesIndex: 1,
          },
        }),
      ).stopActiveTimer({ competitionId: COMPETITION_ID }),
    );
    await outcome('finish', () => timers(competition()).publishBroadcast(COMPETITION_ID, 'finish-competition', {}));

    const safety = new RangeSafetyCommands(recordingPort(sent), { hasLane: () => true, onResult: ignore, log: ignore });
    await outcome('activate safety', () =>
      safety.activateSafetyStop({
        laneIds: [LANE_1],
        safetyStopId: SAFETY_STOP_ID,
        reason: 'Person forward of the line',
        officialName: 'CRO A',
      }),
    );
    await outcome('clear safety', () =>
      safety.clearSafetyStop({
        laneIds: [LANE_1],
        safetyStopId: SAFETY_STOP_ID,
        clearanceReason: 'Range is clear',
        officialName: 'CRO A',
      }),
    );

    const interruptions = new RangeInterruptionCommands(
      recordingPort(sent),
      registry(competition()),
      { onResult: ignore, log: ignore },
      3000,
    );
    await outcome('pause', () =>
      interruptions.pauseLaneTimer({ competitionId: COMPETITION_ID, laneId: LANE_1, interruptionId: INTERRUPTION_ID }),
    );
    await outcome('resume timer', () =>
      interruptions.resumeLaneTimer({
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        interruptionId: INTERRUPTION_ID,
        authorizedRemainingSeconds: 120,
        unlimitedSightingShots: true,
      }),
    );
    await outcome('resume range', () =>
      interruptions.resumeRangeTimers({
        competitionId: COMPETITION_ID,
        laneIds: [LANE_1, LANE_2],
        interruptionId: INTERRUPTION_ID,
        authorizedRemainingSeconds: 90,
        unlimitedSightingShots: false,
      }),
    );
    await outcome('resume match', () =>
      interruptions.resumeLaneMatch({ competitionId: COMPETITION_ID, laneId: LANE_1, interruptionId: INTERRUPTION_ID }),
    );

    const pausedLane = lane({
      competitionState: {
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        sessionId: SESSION_ID,
        phase: 'MATCH',
        currentStage: { index: 1, name: 'Precision Stage', scored: true, totalSeries: 6 },
        currentSeries: { index: 0, shotsRecorded: 2, maxShots: 5 },
        interruption: {
          interruptionId: INTERRUPTION_ID,
          status: 'PAUSED',
          pausedAt: NOW,
          capturedAt: NOW,
          capturedRemainingSeconds: 120,
          capturedTotalSeconds: 300,
          resumeAt: null,
          authorizedRemainingSeconds: null,
          unlimitedSightingShots: null,
        },
        publishedAt: NOW,
      },
    });
    const recovery = (laneSnapshot: DirectorLaneSnapshot) =>
      new QualificationRecoveryCommands(recordingPort(sent), registry(competition(), laneSnapshot), 3000);
    await outcome('start recovery', () =>
      recovery(pausedLane).startQualificationRecovery({
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        runId: RUN_ID,
        decisionId: DECISION_ID,
        interruptionId: INTERRUPTION_ID,
        stageIndex: 1,
        seriesIndex: 0,
        expectedMatchProgramId: 'P25_MATCH_PRECISION_300',
        expectedSeriesShotLimit: 5,
        expectedRecordedShots: 2,
        authorization: {
          phase: 'SERIES_RECOVERY',
          seriesRecovery: {
            treatment: 'COMPLETE_REMAINING_SHOTS',
            shotsToFire: 3,
            execution: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 48, totalSeconds: 144 },
          },
        },
        officialName: 'Jury A',
        decisionRuleReference: 'ISSF 8.8.1.4(a)',
        decidedAt: NOW,
      }),
    );
    await outcome('cancel recovery', () =>
      recovery(lane()).cancelQualificationRecovery({
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        runId: RUN_ID,
        reason: 'Lane failed again',
      }),
    );
    await outcome('apply recovery', () =>
      recovery(
        lane({
          qualificationRecoveryState: {
            runId: RUN_ID,
            status: 'COMPLETED',
            authorization: { phase: 'SERIES_RECOVERY' },
          } as DirectorLaneSnapshot['qualificationRecoveryState'],
        }),
      ).applyQualificationRecovery({
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        runId: RUN_ID,
        appliedBy: 'Jury A',
        statement: 'Recovery shots replace the interrupted shots',
        appliedAt: NOW,
      }),
    );
    await outcome('settle recovery', () =>
      recovery(lane()).settleQualificationRecovery({
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        decisionId: DECISION_ID,
        interruptionId: INTERRUPTION_ID,
        stageIndex: 1,
        seriesIndex: 0,
        expectedMatchProgramId: 'P25_MATCH_PRECISION_300',
        expectedSeriesShotLimit: 5,
        expectedRecordedShots: 5,
        treatment: 'KEEP_RECORDED_SERIES',
        decisionOfficialName: 'Jury A',
        decisionRuleReference: 'ISSF 8.8.1.4(b)',
        decidedAt: NOW,
        appliedBy: 'Jury B',
        statement: 'All shots were recorded',
        appliedAt: NOW,
      }),
    );

    const transferRequest = {
      id: TRANSFER_ID,
      competitionId: COMPETITION_ID,
      sourceLaneId: LANE_1,
      destinationLaneId: LANE_2,
      officialName: 'CRO A',
      statement: 'Target failure',
    };
    const reserve = new ReserveLaneTransferCommands(
      recordingPort(sent, {
        bundle: {
          version: 1,
          request: transferRequest,
          sourceSafetyStopId: SAFETY_STOP_ID,
          capturedAt: NOW,
          summary: {
            athleteId: 'participant-1',
            athleteName: 'Athlete One',
            matchShots: 12,
            totalScoreX10: 1100,
            remainingSeconds: 60,
            rulePackFingerprint: FINGERPRINT,
          },
          competitionJson: '{}',
          sessionJson: '{}',
          assignmentJson: '{}',
          digest: FINGERPRINT,
        },
      }),
      registry(competition(), lane({ safetyState: { status: 'STOPPED' } as DirectorLaneSnapshot['safetyState'] })),
    );
    await outcome('prepare transfer', () =>
      reserve.transferReserveLane({
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        transfer: { operation: 'PREPARE_SOURCE', request: transferRequest },
      }),
    );
    await outcome('retire transfer source', () =>
      reserve.transferReserveLane({
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        transfer: { operation: 'RETIRE_SOURCE', id: TRANSFER_ID, digest: FINGERPRINT },
      }),
    );

    const timedTargets = new TimedTargetCommands(
      recordingPort(sent),
      registry(
        competition(),
        lane({
          timedTargetState: { sequenceId: SEQUENCE_ID, phase: 'COMPLETE' } as DirectorLaneSnapshot['timedTargetState'],
        }),
      ),
      { waitForTimedTargetLaneReadiness: async () => [] },
      3000,
    );
    await outcome('start timed target', () =>
      timedTargets.startTimedTarget({
        competitionId: COMPETITION_ID,
        programId: 'P25_MATCH_PRECISION_300',
        purpose: 'MATCH',
        stageIndex: 1,
        seriesIndex: 0,
        targetLaneIds: [LANE_1, LANE_2],
      }),
    );
    await outcome('unload', () =>
      timedTargets.recordTimedTargetUnload({
        competitionId: COMPETITION_ID,
        sequenceId: SEQUENCE_ID,
        observedAt: NOW,
        officialName: 'CRO A',
        targetLaneIds: [LANE_1],
      }),
    );
    await outcome('cancel timed target', () =>
      timedTargets.cancelTimedTarget({ competitionId: COMPETITION_ID, sequenceId: SEQUENCE_ID, reason: 'Fault' }),
    );

    const finalCompetition = competition({ roundName: 'Final' });
    const finals = (laneSnapshot: DirectorLaneSnapshot, data?: Record<string, unknown>) =>
      new FinalCompetitionCommands(recordingPort(sent, data), registry(finalCompetition, laneSnapshot), 3000);
    const seriesComplete = lane({
      competitionState: {
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        sessionId: SESSION_ID,
        phase: 'SERIES_COMPLETE',
        currentStage: { index: 1, name: 'Final', scored: true, totalSeries: 2 },
        currentSeries: { index: 1, shotsRecorded: 5, maxShots: 5 },
        publishedAt: NOW,
      },
    });
    await outcome('retire', () =>
      finals(lane()).retireFinalist({
        competitionId: COMPETITION_ID,
        laneId: LANE_1,
        checkpointId: DECISION_ID,
        rank: 8,
        afterShot: 10,
      }),
    );
    await outcome('generic shoot-off', () =>
      finals(seriesComplete).startShootOff({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 1,
        timing: { type: 'GENERIC', durationSeconds: 50 },
        shotsPerLane: 1,
        eligibleLaneIds: [LANE_1, LANE_2],
      }),
    );
    await outcome('timed shoot-off', () =>
      finals(seriesComplete).startShootOff({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 2,
        timing: { type: 'TIMED_TARGET', programId: 'P25_SHOOT_OFF', participantExecution: 'SEQUENTIAL' },
        shotsPerLane: 1,
        eligibleLaneIds: [LANE_1, LANE_2],
      }),
    );
    await outcome('stop shoot-off', () =>
      finals(lane()).stopShootOff({
        competitionId: COMPETITION_ID,
        runId: RUN_ID,
        iteration: 2,
        eligibleLaneIds: [LANE_1, LANE_2],
      }),
    );

    const finalist = lane({
      safetyState: { status: 'CLEAR' } as DirectorLaneSnapshot['safetyState'],
      competitionState: { ...seriesComplete.competitionState!, phase: 'MATCH' },
      assignment: {
        competitionId: COMPETITION_ID,
        athlete: { id: 'participant-1' },
      } as DirectorLaneSnapshot['assignment'],
    });
    const evidence = {
      evidence: {
        request: malfunctionRequest,
        status: 'RUNNING',
        captureIssues: [],
        terminalReason: null,
        startedAt: null,
        targetProfileId: null,
        shots: [],
      },
    };
    for (const [operation, reason] of [
      ['START', undefined],
      ['READ', undefined],
      ['CANCEL', 'Jury withdrew the authorization'],
    ] as const) {
      await outcome(`final firing ${operation}`, () =>
        finals(finalist, evidence).executeFinalFiring({
          laneId: LANE_1,
          request: malfunctionRequest,
          operation,
          ...(reason ? { reason } : {}),
        }),
      );
    }

    const transport = new FakeMqttTransport();
    const service = new DirectorMqttService({ directorId: 'director-a', commandTimeoutMs: 1 }, {}, transport);
    await service.connect('mqtt://localhost:1883');
    transport.emitMessage(`saika/lane/${LANE_1}/hardware/state`, {
      laneId: LANE_1,
      laneAlias: 'Lane 1',
      connection: { status: 'connected', manufacturer: 'KOHTO' },
      appVersion: '0.5.0',
      publishedAt: NOW,
    });
    await outcome('probe clock', () => service.probeLaneClock(LANE_1));
    const probe = transport.publications.find((publication) => publication.topic.endsWith('/command/probe-clock'));
    sent.push(`probe-clock ${probe?.topic} ${probe?.payload}`);
    await service.disconnect();

    // Director sends no timer restart today; the port still builds and publishes its released payload.
    const port = recordingPort(sent);
    await port.publishCompetitionCommand(
      COMPETITION_ID,
      'timer-started',
      port.command('timer-started', {
        timerScope: 'SERIES',
        timerStartAt: NOW,
        timerDurationSeconds: 150,
        stageIndex: 1,
        seriesIndex: 1,
      }),
      [LANE_1],
    );

    const published = sent.filter((line) => !line.includes(' rejected: '));
    expect(new Set(published.map((line) => line.split(' ')[0]))).toEqual(new Set(Object.keys(MQTT_COMMAND_ACTIONS)));
    // The port sends payloads as built, so each must already be what its schema accepts unchanged. Only the
    // Final firing cancellation keeps its released key order (runId before request), which parsing would change.
    const keysInOrder = (action: MqttCommandAction, value: object) =>
      JSON.stringify(
        action === 'cancel-malfunction-firing'
          ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
          : value,
      );
    const changedByParsing = published.flatMap((line) => {
      const [action, topic] = line.split(' ') as [MqttCommandAction, string];
      const payload = JSON.parse(line.slice(action.length + topic.length + 2)) as object;
      const parsed = MQTT_COMMAND_SCHEMAS[MQTT_COMMAND_ACTIONS[action].schema].parse(payload) as object;
      return keysInOrder(action, parsed) === keysInOrder(action, payload) ? [] : [action];
    });
    expect(changedByParsing).toEqual([]);
    await expect(`${sent.join('\n')}\n`).toMatchFileSnapshot('./mqtt-command-payloads.txt');
  });
});
