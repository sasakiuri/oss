// SPDX-License-Identifier: Apache-2.0
import { expect, vi } from 'vitest';

import { DirectorMqttService } from '@/main/modules/mqtt/application/DirectorMqttService';
import type { DirectorMqttCallbacks } from '@/main/modules/mqtt/application/DirectorMqttTypes';

import { FakeMqttTransport } from '../FakeMqttTransport';

// Identifiers, Lane payloads and broker helpers the DirectorMqttService tests share.
export const LANE_ID = '11111111-1111-4111-8111-111111111111';
export const SECOND_LANE_ID = '55555555-5555-4555-8555-555555555555';
export const THIRD_LANE_ID = '66666666-6666-4666-8666-666666666666';
export const COMPETITION_ID = '22222222-2222-4222-8222-222222222222';
export const SECOND_COMPETITION_ID = '88888888-8888-4888-8888-888888888888';
export const SESSION_ID = '33333333-3333-4333-8333-333333333333';
export const PARTICIPANT_ID = '44444444-4444-4444-8444-444444444444';
export const INTERRUPTION_ID = '99999999-9999-4999-8999-999999999999';
export const RECOVERY_RUN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const RECOVERY_DECISION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

export function hardwareState() {
  return {
    laneId: LANE_ID,
    laneAlias: 'Lane 1',
    connection: { status: 'connected' as const, manufacturer: 'KOHTO' },
    appVersion: '0.3.0',
    publishedAt: new Date().toISOString(),
  };
}

export function activeTimedLaneState(laneId: string, stageIndex = 1, seriesIndex = 0) {
  return {
    competitionId: COMPETITION_ID,
    laneId,
    sessionId: laneId === LANE_ID ? SESSION_ID : '77777777-7777-4777-8777-777777777777',
    phase: 'MATCH' as const,
    currentStage: { index: stageIndex, name: 'Precision Stage', scored: true, totalSeries: 6 },
    currentSeries: { index: seriesIndex, shotsRecorded: 0, maxShots: 5 },
    publishedAt: '2026-09-03T00:00:02.000Z',
  };
}

export function completedTimedTargetState(laneId: string, nextLoadAllowedAt: string) {
  return {
    schemaVersion: 1 as const,
    sequenceId: laneId === LANE_ID ? '99999999-9999-4999-8999-999999999991' : '99999999-9999-4999-8999-999999999992',
    competitionId: COMPETITION_ID,
    laneId,
    programId: 'P25_SIGHTING_PRECISION_240',
    programLabel: 'Precision sighting series',
    purpose: 'SIGHTING' as const,
    stageIndex: 1,
    seriesIndex: 0,
    targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
    ruleReference: '6.4.13, 8.7.6.4(a,g)',
    phase: 'COMPLETE' as const,
    signal: 'RED' as const,
    shotWindowOpen: false,
    exposureIndex: null,
    exposureCount: 1,
    acceptedShotsInExposure: 0,
    loadAt: '2026-09-02T23:54:00.000Z',
    attentionAt: '2026-09-02T23:55:00.000Z',
    completesAt: '2026-09-02T23:59:07.300Z',
    nextLoadAllowedAt,
    nextTransitionAt: null,
    terminalReason: 'All valid EST recording windows elapsed',
    enforcementMode: 'REQUIRED' as const,
    publishedAt: '2026-09-03T00:00:03.000Z',
  };
}

export function pausedQualificationLaneState(recordedShots = 2) {
  return {
    ...activeTimedLaneState(LANE_ID, 1, 0),
    currentSeries: { index: 0, shotsRecorded: recordedShots, maxShots: 5 },
    interruption: {
      interruptionId: INTERRUPTION_ID,
      status: 'PAUSED' as const,
      pausedAt: '2026-09-03T00:00:00.000Z',
      capturedAt: '2026-09-03T00:00:00.000Z',
      capturedRemainingSeconds: 120,
      capturedTotalSeconds: 300,
      resumeAt: null,
      authorizedRemainingSeconds: null,
      unlimitedSightingShots: null,
    },
  };
}

export function qualificationRecoveryState(status: 'RUNNING' | 'COMPLETED' | 'CANCELLED' = 'RUNNING') {
  return {
    schemaVersion: 1 as const,
    laneId: LANE_ID,
    runId: RECOVERY_RUN_ID,
    sequenceId: RECOVERY_RUN_ID,
    decisionId: RECOVERY_DECISION_ID,
    interruptionId: INTERRUPTION_ID,
    competitionId: COMPETITION_ID,
    stageIndex: 1,
    seriesIndex: 0,
    expectedMatchProgramId: 'P25_MATCH_PRECISION_300',
    executionProgramId: 'P25_MATCH_PRECISION_300:qualification-recovery',
    expectedSeriesShotLimit: 5,
    expectedRecordedShots: 2,
    authorization: {
      phase: 'SERIES_RECOVERY' as const,
      seriesRecovery: {
        treatment: 'COMPLETE_REMAINING_SHOTS' as const,
        shotsToFire: 3,
        execution: { mode: 'SECONDS_PER_SHOT' as const, secondsPerShot: 48, totalSeconds: 144 },
      },
    },
    targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
    loadAt: '2026-09-03T00:00:20.000Z',
    officialName: 'Jury Member',
    decisionRuleReference: 'ISSF 8.8.1.4(a)',
    decidedAt: '2026-09-02T23:59:00.000Z',
    startedAt: '2026-09-03T00:00:01.000Z',
    status,
    terminalReason: status === 'RUNNING' ? null : 'Recovery ended',
    terminalAt: status === 'RUNNING' ? null : '2026-09-03T00:03:00.000Z',
    shots: [],
    publishedAt: '2026-09-03T00:00:02.000Z',
  };
}

export function qualificationRecoveryShot() {
  return {
    schemaVersion: 1 as const,
    laneId: LANE_ID,
    competitionId: COMPETITION_ID,
    runId: RECOVERY_RUN_ID,
    decisionId: RECOVERY_DECISION_ID,
    interruptionId: INTERRUPTION_ID,
    phase: 'SERIES_RECOVERY' as const,
    stageIndex: 1,
    seriesIndex: 0,
    shotId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    x: 1.1,
    y: -0.2,
    rawScoreX10: 101,
    deviceScoreX10: 100,
    calculatedScoreX10: 101,
    effectiveScoreX10: 101,
    innerTen: false,
    firedAt: '2026-09-03T00:00:30.000Z',
    receivedAt: '2026-09-03T00:00:30.010Z',
    observationId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
    scoringGaugeProfileId: 'ISSF_PISTOL_25M_5_6MM_2026',
    publishedAt: '2026-09-03T00:00:30.020Z',
  };
}

export const COMMAND_TIMEOUT_MS = 50;

export function createService(
  transport: FakeMqttTransport,
  onStateChanged = vi.fn(),
  callbacks: Omit<DirectorMqttCallbacks, 'onStateChanged'> = {},
) {
  return new DirectorMqttService(
    { directorId: 'director-test', commandTimeoutMs: COMMAND_TIMEOUT_MS, startDelayMs: 0, resubscribeRetryMs: 10 },
    { ...callbacks, onStateChanged },
    transport,
  );
}

export async function createCompetition(service: DirectorMqttService) {
  return service.createCompetition({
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
  });
}

export function finalLaneState(finalSnapshotCommandId?: string, sessionId = SESSION_ID) {
  return {
    competitionId: COMPETITION_ID,
    laneId: LANE_ID,
    sessionId,
    phase: 'FINISHED' as const,
    currentStage: { index: 1, name: 'Match', scored: true, totalSeries: 6 },
    currentSeries: { index: 5, shotsRecorded: 10, maxShots: 10 },
    ...(finalSnapshotCommandId ? { finalSnapshotCommandId } : {}),
    publishedAt: new Date().toISOString(),
  };
}

export function finalLaneScore(totalScoreX10 = 6000, finalSnapshotCommandId?: string, sessionId = SESSION_ID) {
  const baseShotScore = Math.floor(totalScoreX10 / 60);
  const remainder = totalScoreX10 % 60;
  const shots = Array.from({ length: 60 }, (_, index) => baseShotScore + (index < remainder ? 1 : 0));
  const series = Array.from({ length: 6 }, (_, seriesIndex) => {
    const seriesShots = shots.slice(seriesIndex * 10, (seriesIndex + 1) * 10);
    return {
      seriesIndex,
      shots: seriesShots,
      seriesTotalX10: seriesShots.reduce((sum, shot) => sum + shot, 0),
      isComplete: true,
    };
  });

  return {
    competitionId: COMPETITION_ID,
    laneId: LANE_ID,
    sessionId,
    totalScoreX10,
    totalShotCount: 60,
    acc: 'DECIMAL' as const,
    stages: [
      {
        stageIndex: 1,
        stageName: 'Match',
        stageTotalX10: totalScoreX10,
        series,
      },
    ],
    ...(finalSnapshotCommandId ? { finalSnapshotCommandId } : {}),
    publishedAt: new Date().toISOString(),
  };
}

export function emitFinalLaneSnapshots(
  transport: FakeMqttTransport,
  finalSnapshotCommandId: string,
  totalScoreX10 = 6000,
): void {
  transport.emitMessage(
    `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/state`,
    finalLaneState(finalSnapshotCommandId),
  );
  transport.emitMessage(
    `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/score`,
    finalLaneScore(totalScoreX10, finalSnapshotCommandId),
  );
}

export async function createCompetitionGroup(
  service: DirectorMqttService,
  competitionId: string,
  competitionTypeId: 'BR60S' | 'BP60',
  laneIds: string[],
) {
  const isRifle = competitionTypeId === 'BR60S';
  return service.createCompetition({
    competitionId,
    competitionTypeId,
    competitionTypeName: isRifle ? '10m Beam Rifle 60 shots standing' : '10m Beam Pistol 60 shots',
    discipline: isRifle ? 'BEAM_RIFLE_10M' : 'BEAM_PISTOL_10M',
    roundName: 'Qualification',
    acc: isRifle ? 'DECIMAL' : 'RING',
    shotsPerSeries: 10,
    totalSeries: 6,
    totalShots: 60,
    laneIds,
  });
}

export function publishedCommand(transport: FakeMqttTransport, action: string) {
  const publication = transport.publications.filter((entry) => entry.topic.endsWith(`/command/${action}`)).at(-1);
  if (!publication) throw new Error(`No ${action} command was published`);
  return JSON.parse(publication.payload) as {
    commandId: string;
    issuedAt: string;
    timerStartAt: string;
    expiredAt: string;
  };
}

export function competitionCommandTopic(action: string): string {
  return `saika/competition/${COMPETITION_ID}/command/${action}`;
}

export function acknowledgeCompetitionCommand(
  transport: FakeMqttTransport,
  action: string,
  commandId: string,
  laneId = LANE_ID,
): void {
  transport.emitMessage(`${competitionCommandTopic(action)}/acknowledgement/${laneId}`, {
    commandId,
    laneId,
    status: 'done',
    acknowledgedAt: new Date().toISOString(),
  });
}

export function laneCommandTopic(laneId: string, action: string): string {
  return `saika/lane/${laneId}/command/${action}`;
}

export function acknowledgeLaneCommand(
  transport: FakeMqttTransport,
  laneId: string,
  action: string,
  commandId: string,
): void {
  transport.emitMessage(`${laneCommandTopic(laneId, action)}/acknowledgement`, {
    commandId,
    laneId,
    status: 'done',
    acknowledgedAt: new Date().toISOString(),
  });
}

export const SAFETY_STOP_ID = '77777777-7777-4777-8777-777777777777';

export async function startMatchCompetition(
  service: DirectorMqttService,
  transport: FakeMqttTransport,
  roundName: 'Qualification' | 'Final' = 'Qualification',
  extra: Record<string, unknown> = {},
) {
  await service.connect('mqtt://localhost:1883');
  const created = await createCompetitionGroup(service, COMPETITION_ID, 'BR60S', [LANE_ID, SECOND_LANE_ID]);
  transport.emitMessage(`saika/competition/${COMPETITION_ID}/state`, {
    ...created,
    phase: 'MATCH',
    roundName,
    ...extra,
    publishedAt: new Date(Date.parse(created.publishedAt) + 1).toISOString(),
  });
  return created;
}

export function stopLane(transport: FakeMqttTransport, laneId: string): void {
  transport.emitMessage(`saika/lane/${laneId}/safety/state`, {
    laneId,
    status: 'STOPPED',
    safetyStopId: SAFETY_STOP_ID,
    reason: 'Target failure',
    stoppedBy: 'CRO One',
    stoppedAt: new Date().toISOString(),
    timerSnapshot: null,
    clearedBy: null,
    clearanceReason: null,
    clearedAt: null,
    publishedAt: new Date().toISOString(),
  });
}

export function laneCompetitionCommandTopic(laneId: string, action: string): string {
  return `saika/competition/${COMPETITION_ID}/lane/${laneId}/command/${action}`;
}

export async function waitForPublication(transport: FakeMqttTransport, topic: string, count = 1) {
  await vi.waitFor(() => expect(transport.publications.filter((entry) => entry.topic === topic)).toHaveLength(count), {
    interval: 1,
  });
  const publication = transport.publications.filter((entry) => entry.topic === topic).at(-1)!;
  return { publication, command: JSON.parse(publication.payload) as Record<string, unknown> & { commandId: string } };
}

export function acknowledgeLaneCompetitionCommand(
  transport: FakeMqttTransport,
  laneId: string,
  action: string,
  acknowledgement: Record<string, unknown> & { commandId: string },
): void {
  transport.emitMessage(`${laneCompetitionCommandTopic(laneId, action)}/acknowledgement`, {
    laneId,
    status: 'done',
    acknowledgedAt: new Date().toISOString(),
    ...acknowledgement,
  });
}
