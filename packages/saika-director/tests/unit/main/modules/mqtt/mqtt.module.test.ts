// SPDX-License-Identifier: MIT
import { ISSF_2026_AP60, ISSF_2026_AR60, ISSF_2026_P25 } from '@sasakiuri/saika-rules';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  applyQualificationRecoveryDirector,
  settleQualificationRecoveryDirector,
  cancelQualificationRecoveryDirector,
  connectDirector,
  createDirectorCompetition,
  disconnectDirector,
  finishCompetition,
  getSnapshot,
  getClockStartIssues,
  getTimedTargetStartIssues,
  getTimingEvidenceStartIssues,
  getOperationalStartIssues,
  startMatchDirector,
  startQualificationRecoveryDirector,
  startSightingDirector,
  startTimedTargetDirector,
  startEmbeddedBroker,
  stopEmbeddedBroker,
  setClockQualityPolicyDirector,
  transportCommands,
  directorCallbacks,
} = vi.hoisted(() => ({
  applyQualificationRecoveryDirector: vi.fn(),
  settleQualificationRecoveryDirector: vi.fn(),
  cancelQualificationRecoveryDirector: vi.fn(),
  connectDirector: vi.fn().mockResolvedValue(undefined),
  createDirectorCompetition: vi.fn(),
  disconnectDirector: vi.fn().mockResolvedValue(undefined),
  finishCompetition: vi.fn(),
  getSnapshot: vi.fn(),
  getClockStartIssues: vi.fn(() => []),
  getTimedTargetStartIssues: vi.fn(() => []),
  getTimingEvidenceStartIssues: vi.fn(() => []),
  getOperationalStartIssues: vi.fn(() => []),
  startMatchDirector: vi.fn(),
  startQualificationRecoveryDirector: vi.fn(),
  startSightingDirector: vi.fn(),
  startTimedTargetDirector: vi.fn(),
  startEmbeddedBroker: vi.fn().mockResolvedValue(undefined),
  stopEmbeddedBroker: vi.fn().mockResolvedValue(undefined),
  setClockQualityPolicyDirector: vi.fn(),
  transportCommands: {
    getFinalFiringContext: vi.fn(),
    executeFinalFiring: vi.fn(),
    transferReserveLane: vi.fn(),
    retireFinalist: vi.fn(),
    pauseLaneTimer: vi.fn(),
    resumeLaneTimer: vi.fn(),
    resumeLaneMatch: vi.fn(),
    pauseRangeTimers: vi.fn(),
    resumeRangeTimers: vi.fn(),
    resumeRangeMatch: vi.fn(),
  },
  directorCallbacks: {
    all: null as Record<string, (...args: never[]) => unknown> | null,
    onStateChanged: null as ((snapshot: unknown) => void) | null,
    onCompetitionShotObserved: null as ((shot: Record<string, unknown>, payloadJson: string) => void) | null,
    onQualificationRecoveryStateObserved: null as
      ((state: Record<string, unknown>, payloadJson: string) => void) | null,
    onQualificationRecoveryShotObserved: null as ((shot: Record<string, unknown>, payloadJson: string) => void) | null,
    onFiringBoundary: null as ((boundary: Record<string, unknown>) => void) | null,
  },
}));

vi.mock('@/main/modules/mqtt/application/DirectorMqttService', () => ({
  DirectorMqttService: class {
    constructor(
      _options: unknown,
      callbacks: {
        onStateChanged?: (snapshot: unknown) => void;
        onCompetitionShotObserved?: (shot: Record<string, unknown>, payloadJson: string) => void;
        onQualificationRecoveryStateObserved?: (state: Record<string, unknown>, payloadJson: string) => void;
        onQualificationRecoveryShotObserved?: (shot: Record<string, unknown>, payloadJson: string) => void;
        onFiringBoundary?: (boundary: Record<string, unknown>) => void;
      },
    ) {
      directorCallbacks.all = callbacks as Record<string, (...args: never[]) => unknown>;
      directorCallbacks.onStateChanged = callbacks.onStateChanged ?? null;
      directorCallbacks.onCompetitionShotObserved = callbacks.onCompetitionShotObserved ?? null;
      directorCallbacks.onQualificationRecoveryStateObserved = callbacks.onQualificationRecoveryStateObserved ?? null;
      directorCallbacks.onQualificationRecoveryShotObserved = callbacks.onQualificationRecoveryShotObserved ?? null;
      directorCallbacks.onFiringBoundary = callbacks.onFiringBoundary ?? null;
    }

    connect = connectDirector;
    applyQualificationRecovery = applyQualificationRecoveryDirector;
    settleQualificationRecovery = settleQualificationRecoveryDirector;
    cancelQualificationRecovery = cancelQualificationRecoveryDirector;
    createCompetition = createDirectorCompetition;
    disconnect = disconnectDirector;
    getSnapshot = getSnapshot;
    getCompetition = (competitionId: string) =>
      getSnapshot()?.competitions?.find(
        (competition: { competitionId: string }) => competition.competitionId === competitionId,
      );
    getLane = (laneId: string) => getSnapshot()?.lanes?.find((lane: { laneId: string }) => lane.laneId === laneId);
    getClockStartIssues = getClockStartIssues;
    getTimedTargetStartIssues = getTimedTargetStartIssues;
    setTimedTargetReadinessPolicy = vi.fn();
    setClockQualityPolicy = setClockQualityPolicyDirector;
    getFinalFiringContext = transportCommands.getFinalFiringContext;
    executeFinalFiring = transportCommands.executeFinalFiring;
    transferReserveLane = transportCommands.transferReserveLane;
    retireFinalist = transportCommands.retireFinalist;
    pauseLaneTimer = transportCommands.pauseLaneTimer;
    resumeLaneTimer = transportCommands.resumeLaneTimer;
    resumeLaneMatch = transportCommands.resumeLaneMatch;
    pauseRangeTimers = transportCommands.pauseRangeTimers;
    resumeRangeTimers = transportCommands.resumeRangeTimers;
    resumeRangeMatch = transportCommands.resumeRangeMatch;
    setTimingEvidencePolicy = vi.fn();
    getTimingEvidenceStartIssues = getTimingEvidenceStartIssues;
    startMatch = startMatchDirector;
    startQualificationRecovery = startQualificationRecoveryDirector;
    startSighting = startSightingDirector;
    startTimedTarget = startTimedTargetDirector;
    finishCompetition = finishCompetition;
  },
}));

vi.mock('@/main/modules/mqtt/infra/EmbeddedMqttBroker', () => ({
  EmbeddedMqttBroker: class {
    running = false;
    port = 1883;
    start = startEmbeddedBroker;
    stop = stopEmbeddedBroker;
  },
}));

import type { InferHandlers } from '@sasakiuri/saika-ipc';
import { CommandBus, defineCommand } from '@/main/shared-infra/cqrs/CommandBus';
import { QueryBus, defineQuery } from '@/main/shared-infra/cqrs/QueryBus';
import { GetEventByIdToken } from '@/main/modules/championship';
import { FileCompetitionResultsToken } from '@/main/modules/results';
import { RetireFinalistTransportToken } from '@/main/modules/final-control';
import { ExecuteFinalScriptStepToken, FinalCompetitionTypeToken } from '@/main/modules/final-operations';
import { FinalFiringContextToken, FinalFiringTransportToken } from '@/main/modules/final-recovery-firing';
import { toFiringWindowViolationDto } from '@/main/modules/mqtt/application/toFiringWindowViolationDto';
import { ClockQualityPolicy } from '@/main/modules/mqtt/domain/ClockQualityPolicy';
import { mqttDirectorId } from '@/main/modules/mqtt/application/mqttRuntimeOptions';
import { mqttModule } from '@/main/modules/mqtt/mqtt.module';
import {
  booleanOperationalSetting,
  type OperationalProfileService,
  type OperationalSettingTarget,
} from '@/main/modules/operational-profiles';
import {
  ApplyQualificationRecoveryTransportToken,
  StartQualificationRecoveryTransportToken,
} from '@/main/modules/range-interruptions/domain/IQualificationRecoveryExecutionTransport';
import { ApplyQualificationRecoverySettlementTransportToken } from '@/main/modules/range-interruptions/domain/IQualificationRecoverySettlementTransport';
import {
  LaneInterruptionCommandToken,
  RangeInterruptionCommandToken,
} from '@/main/modules/range-interruptions/domain/IRangeInterruptionCommandTransport';
import {
  competitionTypeFromRulePack,
  RULE_PACK_CALL_TO_LINE_REQUIREMENT_ID,
  RULE_PACK_SIGHTING_TARGET_VISIBILITY_REQUIREMENT_ID,
  RULE_PACK_SETUP_REQUIREMENT_ID,
  RULE_PACK_TARGET_RESET_REQUIREMENT_ID,
} from '@/shared/competitionTypes';
import { BP60 } from '@/shared/competitionTypes/definitions/BP60';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import {
  ResumeReserveLaneToken,
  ResumeReserveMatchToken,
  TransferReserveLaneToken,
} from '@/main/modules/reserve-lane-transfers';
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';
import { mqttContract } from '@/shared/ipc/contracts';
import type { ModuleOutput } from '@/main/shared-infra/module/ModuleDefinition';

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const ISSF_SIGHTING_REQUIREMENT_IDS = [
  RULE_PACK_CALL_TO_LINE_REQUIREMENT_ID,
  RULE_PACK_SIGHTING_TARGET_VISIBILITY_REQUIREMENT_ID,
  RULE_PACK_SETUP_REQUIREMENT_ID,
];

describe('mqttDirectorId', () => {
  it('uses a distinct configured issuer identity and rejects an empty override', () => {
    expect(mqttDirectorId(undefined, 'persisted-director')).toBe('persisted-director');
    expect(mqttDirectorId(' director-a ', 'persisted-director')).toBe('director-a');
    expect(() => mqttDirectorId('   ', 'persisted-director')).toThrow('SAIKA_MQTT_DIRECTOR_ID must not be empty');
  });
});

type MqttHandlers = Pick<
  InferHandlers<typeof mqttContract>,
  | 'getBrokerStatus'
  | 'getStartReadiness'
  | 'getFiringWindowViolations'
  | 'createCompetition'
  | 'setBrokerConfig'
  | 'startMatch'
  | 'startSighting'
  | 'startTimedTarget'
  | 'finishCompetition'
>;

function registerModule(
  eventType: string | null,
  operationalSettingTargets: readonly OperationalSettingTarget[] = [],
): {
  profiles: Pick<OperationalProfileService, 'preview' | 'apply'>;
  handlers: MqttHandlers;
  publishResults: ReturnType<typeof vi.fn>;
  queryEvent: ReturnType<typeof vi.fn>;
  emitEvent: ReturnType<typeof vi.fn>;
  config: Map<string, unknown>;
  firingWindowViolations: Record<string, unknown>[];
  assertCompetitionDataAllowed: ReturnType<typeof vi.fn>;
  getFinalDeclarationStatus: ReturnType<typeof vi.fn>;
  declareFinalResults: ReturnType<typeof vi.fn>;
  startQualificationRecoveryTransport: (
    input: (typeof StartQualificationRecoveryTransportToken)['_input'],
  ) => Promise<unknown>;
  applyQualificationRecoveryTransport: (
    input: (typeof ApplyQualificationRecoveryTransportToken)['_input'],
  ) => Promise<unknown>;
  applyQualificationRecoverySettlementTransport: (
    input: (typeof ApplyQualificationRecoverySettlementTransportToken)['_input'],
  ) => Promise<unknown>;
  output: ModuleOutput;
  executeCommand: CommandBus['execute'];
  executeQuery: QueryBus['execute'];
  appendObservationEvidence: ReturnType<typeof vi.fn>;
  observeShootOffShot: ReturnType<typeof vi.fn>;
} {
  let handlers: MqttHandlers | null = null;
  let profiles: Pick<OperationalProfileService, 'preview' | 'apply'> | null = null;
  const emitEvent = vi.fn();
  const publishResults = vi.fn().mockResolvedValue({
    savedCount: 0,
    errors: [`Event ${EVENT_ID} not found`],
  });
  const queryEvent = vi.fn().mockResolvedValue(
    eventType === null
      ? null
      : {
          id: EVENT_ID,
          name: 'Result event',
          eventType,
          round: 'Qualification',
          sortOrder: 0,
        },
  );
  const config = new Map<string, unknown>([
    ['mqtt.broker.port', 1883],
    ['mqtt.broker.mode', 'embedded'],
    ['mqtt.broker.url', 'mqtt://localhost:1883'],
    ['mqtt.director.id', 'director-test'],
    ['mqtt.commandTimeoutMs', 100],
    ['mqtt.startDelayMs', 0],
    ['clockQuality.mode', 'ADVISORY'],
    ['timingEvidence.mode', 'DISABLED'],
    ['timedTargetReadiness.windowEnforcement', 'ADVISORY'],
    ['timedTargetReadiness.boundedShotTiming', 'ADVISORY'],
    ['timedTargetReadiness.physicalSignals', 'ADVISORY'],
  ]);
  const firingWindowBoundaries: Record<string, unknown>[] = [];
  const firingWindowViolations: Record<string, unknown>[] = [];
  const violationKeys = new Set<string>();
  const assertCompetitionDataAllowed = vi.fn();
  const getFinalDeclarationStatus = vi.fn();
  const declareFinalResults = vi.fn();
  const commandBus = new CommandBus();
  const queryBus = new QueryBus();
  commandBus.register(FileCompetitionResultsToken, (input) => publishResults(FileCompetitionResultsToken, input));
  queryBus.register(GetEventByIdToken, (input) => queryEvent(GetEventByIdToken, input));
  const competitionTypes = new Map(
    [
      BR60S,
      BP60,
      competitionTypeFromRulePack(ISSF_2026_AR60),
      competitionTypeFromRulePack(ISSF_2026_AP60),
      competitionTypeFromRulePack(ISSF_2026_P25),
    ].map((definition) => [definition.id, definition]),
  );

  const appendObservationEvidence = vi.fn();
  const observeShootOffShot = vi.fn();
  const output = mqttModule.register({
    operationalSettingTargets,
    runtimeOptions: {
      mqtt: { embeddedBrokerSecurity: { mode: 'DISABLED' }, directorCredentials: undefined, directorId: undefined },
    } as never,
    competitionStartReadiness: { assertAllowed: vi.fn(), getStartIssues: getOperationalStartIssues },
    database: {} as never,
    eventBus: { emit: emitEvent } as never,
    commandBus,
    queryBus,
    ipcRouter: {
      register: vi.fn((_contract, registeredHandlers) => {
        if (_contract.namespace === 'operationalProfiles') {
          profiles = registeredHandlers as Pick<OperationalProfileService, 'preview' | 'apply'>;
          return;
        }
        handlers = registeredHandlers as MqttHandlers;
      }),
    } as never,
    appConfigService: {
      get: (key: string) => config.get(key),
      set: (key: string, value: unknown) => {
        config.set(key, value);
      },
      setMany: (values: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(values)) config.set(key, value);
      },
    } as never,
    competitionTypeRegistry: {
      get: (id: string) => {
        const definition = competitionTypes.get(id);
        if (!definition) throw new Error(`Unknown competition type ${id}`);
        return definition;
      },
    } as never,
    competitionShotJournal: { append: vi.fn(), findByCompetition: vi.fn(() => []) } as never,
    firingWindowJournal: {
      appendBoundary: vi.fn((boundary: Record<string, unknown>) => {
        firingWindowBoundaries.push(boundary);
        return true;
      }),
      findBoundariesByCompetition: vi.fn((competitionId: string) =>
        firingWindowBoundaries.filter((boundary) => boundary.competitionId === competitionId),
      ),
      appendViolation: vi.fn((violation: Record<string, unknown>) => {
        const key = [
          violation.competitionId,
          violation.laneId,
          violation.sessionId,
          violation.shotId,
          violation.policyRuleId,
        ].join(':');
        if (violationKeys.has(key)) return false;
        violationKeys.add(key);
        firingWindowViolations.push(violation);
        return true;
      }),
      findViolationsByCompetition: vi.fn((competitionId: string) =>
        firingWindowViolations.filter((violation) => violation.competitionId === competitionId),
      ),
    } as never,
    shotObservationEvidenceJournal: { append: appendObservationEvidence, findByCompetition: vi.fn(() => []) } as never,
    competitionDataGuard: { assertAllowed: assertCompetitionDataAllowed },
    reserveTransferDataGuard: { assertAllowed: vi.fn() },
    finalOperationService: { observeShootOffShot } as never,
    finalResultDeclarationService: {
      getStatus: getFinalDeclarationStatus,
      declare: declareFinalResults,
    } as never,
    participantEligibilityReader: {
      blockedForEvent: () => new Map(),
      assess: (participantId: string) => ({
        participantId,
        eligible: true,
        blockingCode: null,
        decisionIds: [],
        reason: null,
      }),
    },
  });

  if (!output) throw new Error('MQTT module returned no output');
  if (!handlers) throw new Error('MQTT handlers were not registered');
  if (!profiles) throw new Error('Operational profile handlers were not registered');
  return {
    profiles,
    handlers,
    publishResults,
    queryEvent,
    emitEvent,
    config,
    firingWindowViolations,
    assertCompetitionDataAllowed,
    getFinalDeclarationStatus,
    declareFinalResults,
    startQualificationRecoveryTransport: (input) => commandBus.execute(StartQualificationRecoveryTransportToken, input),
    applyQualificationRecoveryTransport: (input) => commandBus.execute(ApplyQualificationRecoveryTransportToken, input),
    applyQualificationRecoverySettlementTransport: (input) =>
      commandBus.execute(ApplyQualificationRecoverySettlementTransportToken, input),
    output,
    executeCommand: commandBus.execute.bind(commandBus),
    executeQuery: queryBus.execute.bind(queryBus),
    appendObservationEvidence,
    observeShootOffShot,
  };
}

const LANE_ID = '44444444-4444-4444-8444-444444444444';
const firing = {
  laneId: LANE_ID,
  operation: 'READ' as const,
  request: {
    workflow: 'FINAL_RECOVERY' as const,
    finalIncident: 'MALFUNCTION' as const,
    runId: EVENT_ID,
    competitionId: COMPETITION_ID,
    caseId: '55555555-5555-4555-8555-555555555555',
    authorizationId: '66666666-6666-4666-8666-666666666666',
    participantId: 'participant-1',
    sessionId: '77777777-7777-4777-8777-777777777777',
    rulePackFingerprint: 'f'.repeat(64),
    stageIndex: 1,
    seriesIndex: 2,
    recordedShots: 3,
    remedy: 'COMPLETE_REMAINING_SHOTS' as const,
    shotsToFire: 2,
    officialName: 'Jury A',
    decidedAt: '2026-09-03T00:00:00.000Z',
    loadAt: '2026-09-03T00:00:01.000Z',
  },
};
const transfer = {
  competitionId: COMPETITION_ID,
  laneId: LANE_ID,
  transfer: { operation: 'CANCEL_SOURCE' as const, id: EVENT_ID, digest: 'c'.repeat(64) },
};
const resume = {
  competitionId: COMPETITION_ID,
  laneId: LANE_ID,
  transferId: 'transfer-1',
  grant: {
    id: 'grant-1',
    transferId: 'transfer-1',
    remainingSeconds: 120,
    unlimitedSightingShots: true,
    officialName: 'Jury A',
    statement: 'Resume',
  },
};
const retirement = {
  competitionId: COMPETITION_ID,
  laneId: LANE_ID,
  checkpointId: 'decision-1',
  rank: 8,
  afterShot: 12,
};

describe('mqttModule broker transitions', () => {
  it('never routes unrelated tokens to the event or results handlers', async () => {
    const { executeCommand, executeQuery, publishResults, queryEvent } = registerModule('BR60S');
    await expect(executeCommand(defineCommand<void>('unregistered'), undefined)).rejects.toThrow('unregistered');
    await expect(executeQuery(defineQuery<void, void>('unregistered'), undefined)).rejects.toThrow('unregistered');
    expect(publishResults).not.toHaveBeenCalled();
    expect(queryEvent).not.toHaveBeenCalled();
  });

  it('blocks injected shared policy changes while another competition is active and allows a fresh idle retry', async () => {
    let required = false;
    const write = vi.fn((value: boolean) => {
      required = value;
    });
    const { profiles } = registerModule('BR60S', [
      booleanOperationalSetting({ id: 'access', label: 'Authentication', read: () => required, write }),
    ]);
    getSnapshot.mockReturnValue({
      competitions: [
        { competitionId: COMPETITION_ID, phase: 'NOT_STARTED' },
        { competitionId: 'other', phase: 'MATCH' },
      ],
    });
    const selection = { competitionId: COMPETITION_ID, modes: { access: 'REQUIRED' as const } };
    const result = await profiles.apply({ ...selection, fingerprint: (await profiles.preview(selection)).fingerprint });
    expect(result.results[0]).toMatchObject({
      id: 'access',
      status: 'FAILED',
      message: expect.stringContaining('active competitions'),
    });
    expect(write).not.toHaveBeenCalled();
    getSnapshot.mockReturnValue({ competitions: [{ competitionId: COMPETITION_ID, phase: 'NOT_STARTED' }] });
    expect(
      (await profiles.apply({ ...selection, fingerprint: (await profiles.preview(selection)).fingerprint })).complete,
    ).toBe(true);
    expect(required).toBe(true);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    connectDirector.mockResolvedValue(undefined);
    createDirectorCompetition.mockResolvedValue({ competitionId: COMPETITION_ID });
    disconnectDirector.mockResolvedValue(undefined);
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'BR60S', phase: 'MATCH' }],
      lastCommand: null,
    });
    finishCompetition.mockResolvedValue({
      commandId: '33333333-3333-4333-8333-333333333333',
      action: 'finish-competition',
      success: true,
      lanes: [],
    });
    startMatchDirector.mockResolvedValue({
      commandId: '66666666-6666-4666-8666-666666666666',
      action: 'start-match',
      success: true,
      lanes: [],
    });
    startQualificationRecoveryDirector.mockResolvedValue({
      commandId: '99999999-9999-4999-8999-999999999999',
      action: 'start-qualification-recovery',
      success: true,
      lanes: [],
    });
    applyQualificationRecoveryDirector.mockResolvedValue({
      commandId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      action: 'apply-qualification-recovery',
      success: true,
      lanes: [],
    });
    settleQualificationRecoveryDirector.mockResolvedValue({
      commandId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      action: 'settle-qualification-recovery',
      success: true,
      lanes: [],
    });
    startSightingDirector.mockResolvedValue({
      commandId: '77777777-7777-4777-8777-777777777777',
      action: 'start-sighting',
      success: true,
      lanes: [],
    });
    startTimedTargetDirector.mockResolvedValue({
      commandId: '88888888-8888-4888-8888-888888888888',
      action: 'start-timed-target',
      success: true,
      lanes: [],
    });
  });

  it('assesses saved policies against server-side membership without starting fire', async () => {
    const { handlers } = registerModule('BR60S');
    getSnapshot.mockReturnValue({
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'BR60S', laneIds: ['joined-lane'] }],
    });
    const scope = { competitionId: COMPETITION_ID, phase: 'MATCH' as const };
    expect(await handlers.getStartReadiness(scope)).toMatchObject({ ...scope, laneIds: ['joined-lane'], issues: [] });
    expect(getOperationalStartIssues).toHaveBeenCalledWith({ ...scope, laneIds: ['joined-lane'] });
    expect(getClockStartIssues).toHaveBeenCalledWith(['joined-lane']);
    expect(getTimingEvidenceStartIssues).toHaveBeenCalledWith(['joined-lane']);
    expect(getTimedTargetStartIssues).not.toHaveBeenCalled();
    expect(startMatchDirector).not.toHaveBeenCalled();
    expect(startSightingDirector).not.toHaveBeenCalled();
    getSnapshot.mockReturnValue({ competitions: [] });
    await expect(handlers.getStartReadiness(scope)).rejects.toThrow('Competition not found');
  });

  it('exposes independent timed target policies and includes their checks only for target programs', async () => {
    const { profiles, handlers, config } = registerModule('P25');
    getSnapshot.mockReturnValue({
      competitions: [
        { competitionId: COMPETITION_ID, competitionTypeId: 'P25', phase: 'NOT_STARTED', laneIds: ['joined-lane'] },
      ],
    });
    const modes = {
      'timed-target-windowEnforcement': 'REQUIRED' as const,
      'timing-evidence': 'REQUIRED' as const,
      'timed-target-physicalSignals': 'DISABLED' as const,
    };
    const selection = { competitionId: COMPETITION_ID, modes };
    expect(
      await profiles.apply({ ...selection, fingerprint: (await profiles.preview(selection)).fingerprint }),
    ).toMatchObject({ complete: true });
    expect(config.get('timedTargetReadiness.windowEnforcement')).toBe('REQUIRED');
    expect(config.get('timingEvidence.mode')).toBe('REQUIRED');
    expect(config.get('timedTargetReadiness.physicalSignals')).toBe('DISABLED');
    expect(config.get('timedTargetReadiness.boundedShotTiming')).toBe('ADVISORY');
    await handlers.getStartReadiness({ competitionId: COMPETITION_ID, phase: 'MATCH' });
    expect(getTimedTargetStartIssues).toHaveBeenCalledWith(['joined-lane']);
    getSnapshot.mockReturnValue({
      competitions: [
        { competitionId: COMPETITION_ID, phase: 'NOT_STARTED' },
        { competitionId: 'another-event', phase: 'MATCH' },
      ],
    });
    const changed = { ...selection, modes: { 'timed-target-windowEnforcement': 'DISABLED' as const } };
    const result = await profiles.apply({ ...changed, fingerprint: (await profiles.preview(changed)).fingerprint });
    expect(result.complete).toBe(false);
    expect(config.get('timedTargetReadiness.windowEnforcement')).toBe('REQUIRED');
  });

  it('serializes overlapping broker configuration changes', async () => {
    let releaseFirstConnection!: () => void;
    const firstConnectionBarrier = new Promise<void>((resolve) => {
      releaseFirstConnection = resolve;
    });
    let activeConnections = 0;
    let maximumActiveConnections = 0;
    connectDirector.mockImplementation(async () => {
      activeConnections += 1;
      maximumActiveConnections = Math.max(maximumActiveConnections, activeConnections);
      if (connectDirector.mock.calls.length === 1) await firstConnectionBarrier;
      activeConnections -= 1;
    });
    const { handlers, config } = registerModule('BR60S');

    const firstChange = handlers.setBrokerConfig({ mode: 'external', url: 'mqtt://broker-a:1883' });
    const secondChange = handlers.setBrokerConfig({ mode: 'external', url: 'mqtt://broker-b:1883' });

    await vi.waitFor(() => expect(connectDirector).toHaveBeenCalledTimes(1));
    releaseFirstConnection();
    await Promise.all([firstChange, secondChange]);

    expect(maximumActiveConnections).toBe(1);
    expect(connectDirector.mock.calls.map(([url]) => url)).toEqual(['mqtt://broker-a:1883', 'mqtt://broker-b:1883']);
    expect(config.get('mqtt.broker.url')).toBe('mqtt://broker-b:1883');
  });

  it('answers queries during a broker change and runs every other command after it', async () => {
    let releaseConnection!: () => void;
    connectDirector.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseConnection = resolve;
        }),
    );
    const { handlers, profiles } = registerModule('BR60S');
    const changingBroker = handlers.setBrokerConfig({ mode: 'external', url: 'mqtt://broker-b:1883' });
    await vi.waitFor(() => expect(connectDirector).toHaveBeenCalledTimes(1));

    const brokerProcedures = ['setBrokerConfig', 'connect', 'getBrokerConfig', 'getBrokerStatus'];
    const registered = handlers as unknown as Record<string, (input: unknown) => Promise<unknown>>;
    const settled = new Set<string>();
    const call = (name: string, handler: (input: unknown) => Promise<unknown>) =>
      Promise.resolve()
        .then(() => handler({}))
        .then(
          () => undefined,
          () => undefined,
        )
        .finally(() => settled.add(name));
    const procedures = Object.entries(mqttContract.procedures).filter(([name]) => !brokerProcedures.includes(name));
    const queries = procedures.filter(([, procedure]) => procedure.kind === 'query').map(([name]) => name);
    const commands = procedures.filter(([, procedure]) => procedure.kind === 'command').map(([name]) => name);
    const calls = [
      ...[...queries, ...commands].map((name) => call(name, registered[name]!)),
      call('operationalProfiles.apply', (input) => profiles.apply(input as never)),
    ];
    for (let tick = 0; tick < 5; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));

    expect([...settled].sort()).toEqual([...queries].sort());
    releaseConnection();
    await changingBroker;
    await Promise.all(calls);
    expect(settled.size).toBe(queries.length + commands.length + 1);
  });

  it('waits for in-flight Final, reserve transfer and interruption commands before changing brokers', async () => {
    const commands = [
      {
        execute: (send: CommandBus['execute']) => send(FinalFiringTransportToken, firing),
        run: transportCommands.executeFinalFiring,
        result: 'fired',
      },
      {
        execute: (send: CommandBus['execute']) => send(TransferReserveLaneToken, transfer),
        run: transportCommands.transferReserveLane,
        result: 'transferred',
      },
      {
        execute: (send: CommandBus['execute']) => send(ResumeReserveLaneToken, resume),
        run: transportCommands.resumeLaneTimer,
        result: { success: true, lanes: [] },
      },
      {
        execute: (send: CommandBus['execute']) => send(ResumeReserveMatchToken, resume),
        run: transportCommands.resumeLaneMatch,
        result: { success: true, lanes: [] },
      },
      {
        execute: (send: CommandBus['execute']) => send(RetireFinalistTransportToken, retirement),
        run: transportCommands.retireFinalist,
        result: 'retired',
      },
      {
        execute: (send: CommandBus['execute']) =>
          send(LaneInterruptionCommandToken, {
            competitionId: COMPETITION_ID,
            laneId: LANE_ID,
            interruptionId: 'interruption-1',
            operation: 'PAUSE',
          }),
        run: transportCommands.pauseLaneTimer,
        result: 'paused',
      },
      {
        execute: (send: CommandBus['execute']) =>
          send(RangeInterruptionCommandToken, {
            competitionId: COMPETITION_ID,
            laneIds: [LANE_ID],
            interruptionId: 'interruption-1',
            operation: 'PAUSE',
          }),
        run: transportCommands.pauseRangeTimers,
        result: 'paused',
      },
    ];
    for (const { execute, run, result } of commands) {
      vi.clearAllMocks();
      let releaseCommand!: () => void;
      const commandBarrier = new Promise<void>((resolve) => {
        releaseCommand = resolve;
      });
      run.mockImplementationOnce(async () => {
        await commandBarrier;
        return result;
      });
      const { handlers, executeCommand } = registerModule('BR60S');
      const commandRun = execute(executeCommand);
      await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
      const changingBroker = handlers.setBrokerConfig({ mode: 'external', url: 'mqtt://broker-b:1883' });
      for (let tick = 0; tick < 5; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));

      expect(disconnectDirector).not.toHaveBeenCalled();
      expect(connectDirector).not.toHaveBeenCalled();

      releaseCommand();
      await Promise.all([commandRun, changingBroker]);
      expect(connectDirector).toHaveBeenCalledWith('mqtt://broker-b:1883');
    }
  });

  it('waits for an in-flight competition operation before changing brokers', async () => {
    let releaseFinish!: () => void;
    const finishBarrier = new Promise<void>((resolve) => {
      releaseFinish = resolve;
    });
    finishCompetition.mockImplementationOnce(async () => {
      await finishBarrier;
      return {
        commandId: '33333333-3333-4333-8333-333333333333',
        action: 'finish-competition',
        success: true,
        lanes: [],
      };
    });
    const { handlers } = registerModule('BR60S');

    const finishing = handlers.finishCompetition({ competitionId: COMPETITION_ID });
    await vi.waitFor(() => expect(finishCompetition).toHaveBeenCalledTimes(1));
    const changingBroker = handlers.setBrokerConfig({ mode: 'external', url: 'mqtt://broker-b:1883' });
    await Promise.resolve();

    expect(disconnectDirector).not.toHaveBeenCalled();
    expect(connectDirector).not.toHaveBeenCalled();

    releaseFinish();
    await Promise.all([finishing, changingBroker]);

    expect(disconnectDirector).toHaveBeenCalledTimes(1);
    expect(connectDirector).toHaveBeenCalledWith('mqtt://broker-b:1883');
  });
});

describe('mqttModule wiring', () => {
  const connectedSnapshot = (laneAlias = 'Lane 3') => ({
    connected: true,
    brokerUrl: 'mqtt://localhost:1883',
    activeCompetitionId: null,
    competitions: [],
    lastCommand: null,
    lanes: [{ laneId: LANE_ID, laneAlias, hardware: { connection: { status: 'connected' } } }],
  });
  const callback = (name: string) => {
    const value = directorCallbacks.all?.[name];
    if (!value) throw new Error(`Director callback ${name} was not registered`);
    return value as (...args: unknown[]) => unknown;
  };
  const emitted = (emitEvent: ReturnType<typeof vi.fn>, type: string) =>
    emitEvent.mock.calls.map(([event]) => event as { type: string }).filter((event) => event.type === type);

  beforeEach(() => {
    vi.clearAllMocks();
    getSnapshot.mockReturnValue(connectedSnapshot());
  });

  it('forwards MQTT events to their renderer channels with the same payloads', () => {
    const { output } = registerModule('BR60S');
    const rules = output.eventForwarding as EventForwardingRule[];
    const payload = (eventType: string, event: Record<string, unknown>) =>
      rules.find((rule) => rule.eventType === eventType)!.extractPayload({ type: eventType, ...event } as never);
    const violation = {
      id: 'violation-1',
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      sessionId: 'session-1',
      shotId: 'shot-1',
      kind: 'AFTER_STOP',
      ruleReference: '6.11.1.1(h)',
      evaluatedShotAt: new Date('2026-08-30T00:00:01.000Z'),
      firedAt: new Date('2026-08-30T00:00:02.000Z'),
      receivedAt: new Date('2026-08-30T00:00:03.000Z'),
      observedAt: new Date('2026-08-30T00:00:04.000Z'),
      detectedAt: new Date('2026-08-30T00:00:05.000Z'),
    };
    const evidence = { evidenceId: 'evidence-1', laneId: LANE_ID };
    const snapshot = connectedSnapshot();

    expect(rules.map((rule) => [rule.eventType, rule.event])).toEqual([
      ['LaneConnected', 'laneConnected'],
      ['MqttConnectionError', 'mqttConnectionError'],
      ['MqttControlStateChanged', 'mqttControlStateChanged'],
      ['FiringWindowViolationDetected', 'firingWindowViolationDetected'],
      ['ShotObservationEvidenceObserved', 'shotObservationEvidenceObserved'],
    ]);
    expect(payload('LaneConnected', { timestamp: 1, laneId: LANE_ID, channel: 3 })).toStrictEqual({ channel: 3 });
    expect(payload('MqttConnectionError', { timestamp: 1, message: 'offline' })).toStrictEqual({
      message: 'offline',
    });
    expect(payload('MqttControlStateChanged', { timestamp: 1, snapshot })).toBe(snapshot);
    expect(payload('FiringWindowViolationDetected', { timestamp: 1, violation })).toStrictEqual(
      toFiringWindowViolationDto(violation as never),
    );
    expect(
      payload('ShotObservationEvidenceObserved', {
        timestamp: 1,
        evidence,
        observedAt: new Date('2026-08-30T00:00:06.000Z'),
      }),
    ).toStrictEqual({ ...evidence, observedAt: '2026-08-30T00:00:06.000Z' });
  });

  it('announces each connected Lane channel once and again after a session reset', () => {
    const { emitEvent } = registerModule('BR60S');

    callback('onStateChanged')(connectedSnapshot());
    callback('onStateChanged')(connectedSnapshot());
    expect(emitted(emitEvent, 'LaneConnected')).toEqual([
      { type: 'LaneConnected', timestamp: expect.any(Number), laneId: LANE_ID, channel: 3 },
    ]);
    expect(emitted(emitEvent, 'MqttControlStateChanged')).toHaveLength(2);

    callback('onSessionReset')();
    callback('onStateChanged')(connectedSnapshot());
    expect(emitted(emitEvent, 'LaneConnected')).toHaveLength(2);
  });

  it('reports connection errors', () => {
    const { emitEvent } = registerModule('BR60S');

    callback('onError')('broker refused');

    expect(emitted(emitEvent, 'MqttConnectionError')).toEqual([
      { type: 'MqttConnectionError', timestamp: expect.any(Number), message: 'broker refused' },
    ]);
  });

  it('journals shot observation evidence and keeps receiving when the journal fails', () => {
    const { emitEvent, appendObservationEvidence } = registerModule('BR60S');
    const evidence = { evidenceId: 'evidence-1', laneId: LANE_ID };

    callback('onShotObservationEvidenceObserved')(evidence, '{"evidence":1}');
    appendObservationEvidence.mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    expect(() => callback('onShotObservationEvidenceObserved')(evidence, '{}')).not.toThrow();

    expect(appendObservationEvidence).toHaveBeenNthCalledWith(1, {
      evidence,
      payloadJson: '{"evidence":1}',
      observedAt: expect.any(Date),
    });
    expect(emitted(emitEvent, 'ShotObservationEvidenceObserved')).toEqual([
      {
        type: 'ShotObservationEvidenceObserved',
        timestamp: appendObservationEvidence.mock.calls[0]![0].observedAt.getTime(),
        evidence,
        observedAt: appendObservationEvidence.mock.calls[0]![0].observedAt,
      },
    ]);
  });

  it('passes Final shoot-off shots to the Final operation service and keeps receiving on failure', () => {
    const { observeShootOffShot } = registerModule('BR60S');
    const shot = {
      runId: 'run-1',
      competitionId: COMPETITION_ID,
      iteration: 2,
      laneId: LANE_ID,
      shotId: 'shot-9',
      effectiveScoreX10: 103,
      rawScoreX10: 99,
      x: 1.5,
      y: -2,
      firedAt: '2026-08-30T00:00:05.000Z',
    };

    callback('onCompetitionShootOffShotObserved')(shot);
    observeShootOffShot.mockImplementationOnce(() => {
      throw new Error('closed run');
    });
    expect(() => callback('onCompetitionShootOffShotObserved')(shot)).not.toThrow();

    expect(observeShootOffShot).toHaveBeenNthCalledWith(1, {
      runId: 'run-1',
      competitionId: COMPETITION_ID,
      iteration: 2,
      laneId: LANE_ID,
      shotId: 'shot-9',
      scoreX10: 103,
      x: 1.5,
      y: -2,
      firedAt: '2026-08-30T00:00:05.000Z',
    });
  });

  it('serves Final retirement, Final firing and reserve transfer commands for other modules', async () => {
    const { executeCommand, executeQuery } = registerModule('BR60S');
    const context = { laneId: LANE_ID };
    transportCommands.getFinalFiringContext.mockReturnValue(context);
    transportCommands.executeFinalFiring.mockResolvedValue('fired');
    transportCommands.transferReserveLane.mockResolvedValue('transferred');
    await expect(
      executeQuery(FinalFiringContextToken, { competitionId: COMPETITION_ID, laneId: LANE_ID }),
    ).resolves.toBe(context);
    expect(transportCommands.getFinalFiringContext).toHaveBeenCalledWith({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
    });
    getSnapshot.mockReturnValue({
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'AR60_FINAL' }],
    });
    await expect(executeQuery(FinalCompetitionTypeToken, { competitionId: COMPETITION_ID })).resolves.toBe(
      'AR60_FINAL',
    );
    await expect(executeQuery(FinalCompetitionTypeToken, { competitionId: EVENT_ID })).resolves.toBeNull();
    await expect(executeCommand(FinalFiringTransportToken, firing)).resolves.toBe('fired');
    expect(transportCommands.executeFinalFiring).toHaveBeenCalledWith(firing);
    await expect(executeCommand(TransferReserveLaneToken, transfer)).resolves.toBe('transferred');
    expect(transportCommands.transferReserveLane).toHaveBeenCalledWith(transfer);
    transportCommands.retireFinalist.mockResolvedValueOnce('retired');
    await expect(executeCommand(RetireFinalistTransportToken, retirement)).resolves.toBe('retired');
    expect(transportCommands.retireFinalist).toHaveBeenCalledWith(retirement);

    transportCommands.resumeLaneTimer.mockResolvedValueOnce({ success: true, lanes: [] });
    await expect(executeCommand(ResumeReserveLaneToken, resume)).resolves.toBeUndefined();
    expect(transportCommands.resumeLaneTimer).toHaveBeenCalledWith({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      interruptionId: 'transfer-1',
      authorizedRemainingSeconds: 120,
      unlimitedSightingShots: true,
    });
    transportCommands.resumeLaneTimer.mockResolvedValueOnce({
      success: false,
      lanes: [{ error: { message: 'Lane busy' } }],
    });
    await expect(executeCommand(ResumeReserveLaneToken, resume)).rejects.toThrow(new Error('Lane busy'));
    transportCommands.resumeLaneTimer.mockResolvedValueOnce({ success: false, lanes: [] });
    await expect(executeCommand(ResumeReserveLaneToken, resume)).rejects.toThrow(
      new Error('Lane resume was not acknowledged'),
    );

    transportCommands.resumeLaneMatch.mockResolvedValueOnce({ success: true, lanes: [] });
    await expect(executeCommand(ResumeReserveMatchToken, resume)).resolves.toBeUndefined();
    expect(transportCommands.resumeLaneMatch).toHaveBeenCalledWith({
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      interruptionId: 'transfer-1',
    });
    transportCommands.resumeLaneMatch.mockResolvedValueOnce({
      success: false,
      lanes: [{ error: { message: 'No MATCH' } }],
    });
    await expect(executeCommand(ResumeReserveMatchToken, resume)).rejects.toThrow(new Error('No MATCH'));
    transportCommands.resumeLaneMatch.mockResolvedValueOnce({ success: false, lanes: [] });
    await expect(executeCommand(ResumeReserveMatchToken, resume)).rejects.toThrow(
      new Error('MATCH resume was not acknowledged'),
    );
  });

  it('serves the range interruption Lane and range commands for the interruption ledger', async () => {
    const { executeCommand } = registerModule('BR60S');
    const lane = { competitionId: COMPETITION_ID, laneId: LANE_ID, interruptionId: 'interruption-1' };
    const range = { competitionId: COMPETITION_ID, laneIds: [LANE_ID], interruptionId: 'interruption-1' };
    const grant = { authorizedRemainingSeconds: 120, unlimitedSightingShots: true };
    for (const name of Object.keys(transportCommands) as (keyof typeof transportCommands)[]) {
      transportCommands[name].mockResolvedValue(name);
    }

    await expect(executeCommand(LaneInterruptionCommandToken, { ...lane, operation: 'PAUSE' })).resolves.toBe(
      'pauseLaneTimer',
    );
    await expect(
      executeCommand(LaneInterruptionCommandToken, { ...lane, operation: 'RESUME', ...grant }),
    ).resolves.toBe('resumeLaneTimer');
    await expect(executeCommand(LaneInterruptionCommandToken, { ...lane, operation: 'MATCH_RESUME' })).resolves.toBe(
      'resumeLaneMatch',
    );
    await expect(executeCommand(RangeInterruptionCommandToken, { ...range, operation: 'PAUSE' })).resolves.toBe(
      'pauseRangeTimers',
    );
    await expect(
      executeCommand(RangeInterruptionCommandToken, { ...range, operation: 'RESUME', ...grant }),
    ).resolves.toBe('resumeRangeTimers');
    await expect(executeCommand(RangeInterruptionCommandToken, { ...range, operation: 'MATCH_RESUME' })).resolves.toBe(
      'resumeRangeMatch',
    );
    expect(transportCommands.pauseLaneTimer).toHaveBeenCalledWith(lane);
    expect(transportCommands.resumeLaneTimer).toHaveBeenCalledWith({ ...lane, ...grant });
    expect(transportCommands.resumeLaneMatch).toHaveBeenCalledWith(lane);
    expect(transportCommands.pauseRangeTimers).toHaveBeenCalledWith(range);
    expect(transportCommands.resumeRangeTimers).toHaveBeenCalledWith({ ...range, ...grant });
    expect(transportCommands.resumeRangeMatch).toHaveBeenCalledWith(range);
  });

  it('reports broker status', async () => {
    const { handlers } = registerModule('BR60S');

    await expect(handlers.getBrokerStatus()).resolves.toEqual({
      brokerRunning: false,
      clientConnected: true,
      brokerPort: 1883,
      localAddresses: expect.any(Array),
    });
  });

  it('starts the embedded broker and reports a failed first connection one second later', async () => {
    const { output, emitEvent, config } = registerModule('BR60S');
    const [broker, client] = output.lifecycle!;
    vi.useFakeTimers();
    try {
      expect([broker!.name, client!.name]).toEqual(['EmbeddedMqttBroker', 'DirectorMqttService']);
      await broker!.start();
      expect(startEmbeddedBroker).toHaveBeenCalledOnce();
      config.set('mqtt.broker.mode', 'external');
      await broker!.start();
      expect(startEmbeddedBroker).toHaveBeenCalledOnce();

      connectDirector.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
      await client!.start();
      expect(emitted(emitEvent, 'MqttConnectionError')).toEqual([]);
      await vi.advanceTimersByTimeAsync(999);
      expect(emitted(emitEvent, 'MqttConnectionError')).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(emitted(emitEvent, 'MqttConnectionError')).toEqual([
        {
          type: 'MqttConnectionError',
          timestamp: expect.any(Number),
          message: 'Failed to connect to MQTT broker: connect ECONNREFUSED',
        },
      ]);

      await client!.stop();
      expect(disconnectDirector).toHaveBeenCalled();
      await broker!.stop();
      expect(stopEmbeddedBroker).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('mqttModule operational setting targets', () => {
  const injectedTargets = (): OperationalSettingTarget[] => {
    let shared = false;
    let competitionMode: 'DISABLED' | 'ADVISORY' | 'REQUIRED' = 'ADVISORY';
    return [
      booleanOperationalSetting({
        id: 'shared-policy',
        label: 'Shared policy',
        read: () => shared,
        write: (required) => {
          shared = required;
        },
      }),
      {
        id: 'competition-policy',
        label: 'Competition policy',
        scope: 'COMPETITION',
        read: () => ({ mode: competitionMode, context: 'competition context' }),
        write: (_competitionId, mode) => {
          competitionMode = mode;
        },
      },
    ];
  };

  beforeEach(() => {
    vi.clearAllMocks();
    getSnapshot.mockReturnValue({ competitions: [{ competitionId: COMPETITION_ID, phase: 'NOT_STARTED' }] });
  });

  it('lists the injected targets first, then the timing, clock and timed target policies', async () => {
    const { profiles } = registerModule('BR60S', injectedTargets());

    const preview = await profiles.preview({ competitionId: COMPETITION_ID, modes: {} });

    expect(preview.changes).toEqual([
      {
        id: 'shared-policy',
        label: 'Shared policy',
        scope: 'DIRECTOR',
        supportedModes: ['DISABLED', 'REQUIRED'],
        before: 'DISABLED',
        after: 'DISABLED',
        context: 'false',
      },
      {
        id: 'competition-policy',
        label: 'Competition policy',
        scope: 'COMPETITION',
        supportedModes: ['DISABLED', 'ADVISORY', 'REQUIRED'],
        before: 'ADVISORY',
        after: 'ADVISORY',
        context: 'competition context',
      },
      {
        id: 'timing-evidence',
        label: 'Lane measurement evidence, expiry and installation match',
        scope: 'DIRECTOR',
        supportedModes: ['DISABLED', 'ADVISORY', 'REQUIRED'],
        before: 'DISABLED',
        after: 'DISABLED',
        context: 'Applies before timed commands on every selected Lane.',
      },
      {
        id: 'clock',
        label: 'Clock quality',
        scope: 'DIRECTOR',
        supportedModes: ['DISABLED', 'ADVISORY', 'REQUIRED'],
        before: 'ADVISORY',
        after: 'ADVISORY',
        context: JSON.stringify({
          mode: 'ADVISORY',
          maxAbsoluteOffsetMilliseconds: undefined,
          maxUncertaintyMilliseconds: undefined,
          maxSampleAgeMilliseconds: undefined,
        }),
      },
      ...(
        [
          ['windowEnforcement', 'Lane firing-window enforcement'],
          ['boundedShotTiming', 'Lane measured shot timing'],
          ['physicalSignals', 'Integrated target signals'],
        ] as const
      ).map(([key, label]) => ({
        id: `timed-target-${key}`,
        label,
        scope: 'DIRECTOR',
        supportedModes: ['DISABLED', 'ADVISORY', 'REQUIRED'],
        before: 'ADVISORY',
        after: 'ADVISORY',
        context: 'Applies before timed target firing on every selected Lane.',
      })),
    ]);
  });

  it('refuses every shared policy with its own message while another competition is active', async () => {
    const { profiles, config } = registerModule('BR60S', injectedTargets());
    getSnapshot.mockReturnValue({
      competitions: [
        { competitionId: COMPETITION_ID, phase: 'NOT_STARTED' },
        { competitionId: 'finished', phase: 'MATCH_COMPLETE' },
        { competitionId: 'running', phase: 'SIGHTING' },
      ],
    });
    const selection = {
      competitionId: COMPETITION_ID,
      modes: {
        'shared-policy': 'REQUIRED' as const,
        'competition-policy': 'REQUIRED' as const,
        'timing-evidence': 'REQUIRED' as const,
        clock: 'REQUIRED' as const,
        'timed-target-windowEnforcement': 'REQUIRED' as const,
        'timed-target-boundedShotTiming': 'REQUIRED' as const,
        'timed-target-physicalSignals': 'REQUIRED' as const,
      },
    };

    const result = await profiles.apply({ ...selection, fingerprint: (await profiles.preview(selection)).fingerprint });

    expect(result.results).toEqual([
      {
        id: 'shared-policy',
        status: 'FAILED',
        message: 'Finish active competitions before changing a shared Director policy',
      },
      { id: 'competition-policy', status: 'APPLIED', message: 'Saved and confirmed' },
      {
        id: 'timing-evidence',
        status: 'FAILED',
        message: 'Finish active competitions before changing shared timing evidence policy',
      },
      { id: 'clock', status: 'FAILED', message: 'Finish active competitions before changing the shared clock policy' },
      ...['windowEnforcement', 'boundedShotTiming', 'physicalSignals'].map((key) => ({
        id: `timed-target-${key}`,
        status: 'FAILED',
        message: 'Finish active competitions before changing a shared timed target policy',
      })),
    ]);
    expect(config.get('timingEvidence.mode')).toBe('DISABLED');
    expect(config.get('clockQuality.mode')).toBe('ADVISORY');
    expect(config.get('timedTargetReadiness.windowEnforcement')).toBe('ADVISORY');
    expect(setClockQualityPolicyDirector).not.toHaveBeenCalled();
  });

  it('saves the clock mode and applies the new clock policy while no competition is active', async () => {
    const { profiles, config } = registerModule('BR60S');
    const selection = { competitionId: COMPETITION_ID, modes: { clock: 'REQUIRED' as const } };

    const result = await profiles.apply({ ...selection, fingerprint: (await profiles.preview(selection)).fingerprint });

    expect(result.results.find(({ id }) => id === 'clock')).toEqual({
      id: 'clock',
      status: 'APPLIED',
      message: 'Saved and confirmed',
    });
    expect(config.get('clockQuality.mode')).toBe('REQUIRED');
    expect(setClockQualityPolicyDirector).toHaveBeenCalledExactlyOnceWith(expect.any(ClockQualityPolicy));
  });
});

describe('mqttModule Final script steps', () => {
  it('does not replay a RESULTS ARE FINAL cue after the declaration gains a review blocker', async () => {
    const { executeCommand, getFinalDeclarationStatus, declareFinalResults } = registerModule('AR60');
    getFinalDeclarationStatus.mockResolvedValue({
      declaration: { id: '55555555-5555-4555-8555-555555555555' },
      declarationCurrent: false,
      issues: ['Irregular shot case is unresolved'],
    });

    await expect(
      executeCommand(ExecuteFinalScriptStepToken, {
        competitionId: COMPETITION_ID,
        runId: '33333333-3333-4333-8333-333333333333',
        confirmationEntryId: '44444444-4444-4444-8444-444444444444',
        branch: 'MAIN',
        iteration: 0,
        step: {
          id: 'declare-results',
          actor: 'CRO',
          kind: 'DECLARATION',
          text: 'RESULTS ARE FINAL',
          ruleReference: '6.17.3(j)',
          timing: { mode: 'MANUAL' },
          effect: { type: 'DECLARE_RESULTS' },
        },
        eligibleLaneIds: [],
        acknowledgedRequirementIds: [],
        declaration: {
          eventId: EVENT_ID,
          finalProtestsResolved: true,
          resultProcessConfirmed: true,
          statement: 'RESULTS ARE FINAL',
          officialName: 'CRO A',
        },
      }),
    ).rejects.toThrow('no longer current or has review blockers');
    expect(declareFinalResults).not.toHaveBeenCalled();
  });
});

describe('mqttModule competition definition adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createDirectorCompetition.mockResolvedValue({ competitionId: COMPETITION_ID });
    startMatchDirector.mockResolvedValue({
      commandId: '66666666-6666-4666-8666-666666666666',
      action: 'start-match',
      success: true,
      lanes: [],
    });
    startSightingDirector.mockResolvedValue({
      commandId: '77777777-7777-4777-8777-777777777777',
      action: 'start-sighting',
      success: true,
      lanes: [],
    });
    startTimedTargetDirector.mockResolvedValue({
      commandId: '88888888-8888-4888-8888-888888888888',
      action: 'start-timed-target',
      success: true,
      lanes: [],
    });
    startQualificationRecoveryDirector.mockResolvedValue({
      commandId: '99999999-9999-4999-8999-999999999999',
      action: 'start-qualification-recovery',
      success: true,
      lanes: [],
    });
    applyQualificationRecoveryDirector.mockResolvedValue({
      commandId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      action: 'apply-qualification-recovery',
      success: true,
      lanes: [],
    });
    settleQualificationRecoveryDirector.mockResolvedValue({
      commandId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      action: 'settle-qualification-recovery',
      success: true,
      lanes: [],
    });
  });

  it('creates an AR60 competition with Rule Pack-derived Lane metadata', async () => {
    const { handlers } = registerModule('AR60');

    await handlers.createCompetition({ competitionTypeId: 'AR60', laneIds: [EVENT_ID] });

    expect(createDirectorCompetition).toHaveBeenCalledWith({
      competitionTypeId: 'AR60',
      competitionTypeName: '10m Air Rifle 60 shots',
      competitionUnit: 'INDIVIDUAL',
      discipline: 'AIR_RIFLE_10M',
      roundName: 'Qualification',
      acc: 'DECIMAL',
      shotsPerSeries: 10,
      totalSeries: 6,
      totalShots: 60,
      definitionBinding: {
        protocolVersion: 1,
        compatibilityMode: 'REQUIRED',
        rulePack: expect.objectContaining({
          id: 'ISSF:2026:AR60:QUALIFICATION',
          schemaVersion: 1,
          fingerprint: {
            algorithm: 'SHA-256',
            value: expect.stringMatching(/^[a-f0-9]{64}$/),
          },
        }),
      },
      laneIds: [],
    });
  });

  it('persists and emits a review-only event for an ISSF shot before SIGHTING START', async () => {
    const snapshot = {
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'AR60', phase: 'NOT_STARTED' }],
      lastCommand: null,
    };
    getSnapshot.mockReturnValue(snapshot);
    const { handlers, emitEvent, firingWindowViolations } = registerModule('AR60');
    directorCallbacks.onStateChanged?.(snapshot);
    directorCallbacks.onFiringBoundary?.({
      competitionId: COMPETITION_ID,
      phase: 'SIGHTING',
      transition: 'OPEN',
      occurredAt: new Date('2026-08-30T00:00:10.000Z'),
      commandId: '33333333-3333-4333-8333-333333333333',
      commandIssuedAt: new Date('2026-08-30T00:00:09.000Z'),
      sourceAction: 'start-sighting',
    });
    directorCallbacks.onCompetitionShotObserved?.(
      {
        competitionId: COMPETITION_ID,
        laneId: '44444444-4444-4444-8444-444444444444',
        sessionId: '55555555-5555-4555-8555-555555555555',
        shotId: '66666666-6666-4666-8666-666666666666',
        observationId: '77777777-7777-4777-8777-777777777777',
        x: 0,
        y: 0,
        rawScoreX10: 100,
        deviceScoreX10: 100,
        calculatedScoreX10: 100,
        effectiveScoreX10: 100,
        receivedAt: '2026-08-30T00:00:05.010Z',
        innerTen: false,
        mode: 'SIGHTING',
        timestamp: '2026-08-30T00:00:05.000Z',
        stageIndex: 0,
        scored: true,
        seriesIndex: 0,
        shotNumberInSeries: 1,
        isRecorded: true,
        isReplay: false,
        publishedAt: '2026-08-30T00:00:05.020Z',
      },
      '{}',
    );

    expect(firingWindowViolations).toHaveLength(1);
    expect(firingWindowViolations[0]).toMatchObject({
      kind: 'BEFORE_PREPARATION_AND_SIGHTING_START',
      ruleReference: '6.11.1.1(h)',
    });
    expect(emitEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'FiringWindowViolationDetected',
        violation: expect.objectContaining({ ruleReference: '6.11.1.1(h)' }),
      }),
    );
    await expect(handlers.getFiringWindowViolations({ competitionId: COMPETITION_ID })).resolves.toEqual([
      expect.objectContaining({ kind: 'BEFORE_PREPARATION_AND_SIGHTING_START' }),
    ]);
  });

  it('requires setup readiness for an initial Rule Pack-backed sighting start', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'AR60', phase: 'NOT_STARTED' }],
      lastCommand: null,
    });
    const { handlers } = registerModule('AR60');

    await expect(handlers.startSighting({ competitionId: COMPETITION_ID, durationSeconds: 900 })).rejects.toThrow(
      new RegExp(`requires SIGHTING start acknowledgement.*${RULE_PACK_CALL_TO_LINE_REQUIREMENT_ID}`),
    );
    expect(startSightingDirector).not.toHaveBeenCalled();

    await expect(
      handlers.startSighting({
        competitionId: COMPETITION_ID,
        durationSeconds: 900,
        acknowledgedRequirementIds: ISSF_SIGHTING_REQUIREMENT_IDS.slice(0, 2),
      }),
    ).rejects.toThrow(new RegExp(RULE_PACK_SETUP_REQUIREMENT_ID));

    await handlers.startSighting({
      competitionId: COMPETITION_ID,
      durationSeconds: 900,
      acknowledgedRequirementIds: ISSF_SIGHTING_REQUIREMENT_IDS,
    });
    expect(startSightingDirector).toHaveBeenCalledWith({ competitionId: COMPETITION_ID, durationSeconds: 900 });
  });

  it('does not repeat initial setup acknowledgement for a pending-Lane sighting retry', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'AR60', phase: 'SIGHTING' }],
      lastCommand: null,
    });
    const { handlers } = registerModule('AR60');

    await handlers.startSighting({
      competitionId: COMPETITION_ID,
      durationSeconds: 900,
      targetLaneIds: [EVENT_ID],
    });

    expect(startSightingDirector).toHaveBeenCalledWith({
      competitionId: COMPETITION_ID,
      durationSeconds: 900,
      targetLaneIds: [EVENT_ID],
    });
  });

  it('does not queue an unconfirmed MATCH start while the sighting end is pending', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'AR60', phase: 'SIGHTING' }],
      lastCommand: null,
    });
    const { handlers } = registerModule('AR60');
    await expect(handlers.startMatch({ competitionId: COMPETITION_ID, durationSeconds: 4500 })).rejects.toThrow(
      new RegExp(RULE_PACK_TARGET_RESET_REQUIREMENT_ID),
    );
    expect(startMatchDirector).not.toHaveBeenCalled();
  });

  it('requires target-reset confirmation for a Rule Pack-backed MATCH start', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'AR60', phase: 'SIGHTING_COMPLETE' }],
      lastCommand: null,
    });
    const { handlers } = registerModule('AR60');

    await expect(handlers.startMatch({ competitionId: COMPETITION_ID, durationSeconds: 4_500 })).rejects.toThrow(
      new RegExp(`requires MATCH start acknowledgement.*${RULE_PACK_TARGET_RESET_REQUIREMENT_ID}`),
    );
    expect(startMatchDirector).not.toHaveBeenCalled();

    await expect(
      handlers.startMatch({
        competitionId: COMPETITION_ID,
        durationSeconds: 4_500,
        acknowledgedRequirementIds: [RULE_PACK_SETUP_REQUIREMENT_ID],
      }),
    ).rejects.toThrow(new RegExp(RULE_PACK_TARGET_RESET_REQUIREMENT_ID));

    await handlers.startMatch({
      competitionId: COMPETITION_ID,
      durationSeconds: 4_500,
      acknowledgedRequirementIds: [RULE_PACK_TARGET_RESET_REQUIREMENT_ID],
    });
    expect(startMatchDirector).toHaveBeenCalledWith({ competitionId: COMPETITION_ID, durationSeconds: 4_500 });
  });

  it('keeps local competition MATCH starts independent of ISSF target-reset policy', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'BR60S', phase: 'SIGHTING_COMPLETE' }],
      lastCommand: null,
    });
    const { handlers } = registerModule('BR60S');

    await handlers.startMatch({ competitionId: COMPETITION_ID, durationSeconds: 2_700 });

    expect(startMatchDirector).toHaveBeenCalledWith({ competitionId: COMPETITION_ID, durationSeconds: 2_700 });
  });

  it('separates conventional MATCH timers from independently timed 25m programs', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'AR60', phase: 'MATCH' }],
      lastCommand: null,
    });
    const conventional = registerModule('AR60');
    await expect(conventional.handlers.startMatch({ competitionId: COMPETITION_ID })).rejects.toThrow(
      'requires a generic MATCH timer duration',
    );

    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'P25', phase: 'SIGHTING_COMPLETE' }],
      lastCommand: null,
    });
    const timed = registerModule('P25');
    await timed.handlers.startMatch({ competitionId: COMPETITION_ID });

    expect(startMatchDirector).toHaveBeenCalledWith({ competitionId: COMPETITION_ID });
  });

  it('accepts only the Rule Pack program bound to the current 25m stage and series', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [
        {
          competitionId: COMPETITION_ID,
          competitionTypeId: 'P25',
          roundName: 'Qualification',
          phase: 'MATCH',
        },
      ],
      lastCommand: null,
    });
    const { handlers } = registerModule('P25');
    const validInput = {
      competitionId: COMPETITION_ID,
      programId: 'P25_MATCH_PRECISION_240',
      purpose: 'MATCH' as const,
      stageIndex: 1,
      seriesIndex: 0,
    };

    await handlers.startTimedTarget(validInput);
    expect(startTimedTargetDirector).toHaveBeenCalledWith(validInput);

    await expect(handlers.startTimedTarget({ ...validInput, programId: 'P25_MATCH_RAPID_3_7' })).rejects.toThrow(
      'does not match MATCH at 1:0',
    );
    expect(startTimedTargetDirector).toHaveBeenCalledTimes(1);
  });

  it('passes an explicit Qualification recovery authorization only when its Rule Pack facts match', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [
        {
          competitionId: COMPETITION_ID,
          competitionTypeId: 'P25',
          roundName: 'Qualification',
          phase: 'MATCH',
        },
      ],
      lastCommand: null,
    });
    const { startQualificationRecoveryTransport } = registerModule('P25');
    const validInput = {
      competitionId: COMPETITION_ID,
      laneId: '22222222-2222-4222-8222-222222222222',
      runId: '33333333-3333-4333-8333-333333333333',
      decisionId: '44444444-4444-4444-8444-444444444444',
      interruptionId: '55555555-5555-4555-8555-555555555555',
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
      expectedSeriesShotLimit: 5,
      expectedRecordedShots: 0,
      authorization: {
        phase: 'SERIES_RECOVERY' as const,
        seriesRecovery: {
          treatment: 'ANNUL_AND_REPEAT' as const,
          shotsToFire: 5,
          execution: { mode: 'SAME_TIMED_TARGET_PROGRAM' as const },
        },
      },
      officialName: 'Jury Member',
      decisionRuleReference: 'ISSF 8.8.1.4(a)',
      decidedAt: '2026-09-03T00:00:00.000Z',
    };

    await startQualificationRecoveryTransport(validInput);
    expect(startQualificationRecoveryDirector).toHaveBeenCalledWith(validInput);

    await expect(
      startQualificationRecoveryTransport({ ...validInput, expectedMatchProgramId: 'P25_MATCH_RAPID_3_7' }),
    ).rejects.toThrow('does not match 1:0');
    expect(startQualificationRecoveryDirector).toHaveBeenCalledTimes(1);
  });

  it('names the failed competition-definition precondition of each control', async () => {
    const competitionOf = (competitionTypeId: string, phase: string, roundName = 'Qualification') =>
      getSnapshot.mockReturnValue({
        connected: true,
        brokerUrl: 'mqtt://localhost:1883',
        activeCompetitionId: COMPETITION_ID,
        lanes: [],
        competitions: [{ competitionId: COMPETITION_ID, competitionTypeId, roundName, phase }],
        lastCommand: null,
      });
    const target = {
      competitionId: COMPETITION_ID,
      programId: 'P25_MATCH_PRECISION_240',
      purpose: 'MATCH' as const,
      stageIndex: 1,
      seriesIndex: 0,
    };
    const recovery = {
      competitionId: COMPETITION_ID,
      laneId: '22222222-2222-4222-8222-222222222222',
      runId: '33333333-3333-4333-8333-333333333333',
      decisionId: '44444444-4444-4444-8444-444444444444',
      interruptionId: '55555555-5555-4555-8555-555555555555',
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
      expectedSeriesShotLimit: 5,
      expectedRecordedShots: 0,
      authorization: {
        phase: 'SERIES_RECOVERY' as const,
        seriesRecovery: {
          treatment: 'ANNUL_AND_REPEAT' as const,
          shotsToFire: 5,
          execution: { mode: 'SAME_TIMED_TARGET_PROGRAM' as const },
        },
      },
      officialName: 'Jury Member',
      decisionRuleReference: 'ISSF 8.8.1.4(a)',
      decidedAt: '2026-09-03T00:00:00.000Z',
    };
    const settlement = {
      competitionId: COMPETITION_ID,
      laneId: recovery.laneId,
      decisionId: recovery.decisionId,
      interruptionId: recovery.interruptionId,
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
      expectedSeriesShotLimit: 5,
      expectedRecordedShots: 4,
      treatment: 'KEEP_RECORDED_SERIES' as const,
      decisionOfficialName: 'Jury Member',
      decisionRuleReference: 'ISSF 8.8.1.4(b)',
      decidedAt: '2026-09-03T00:00:00.000Z',
      appliedBy: 'Jury Member B',
      statement: 'Every shot of the series was recorded.',
      appliedAt: '2026-09-03T00:01:00.000Z',
    };

    competitionOf('P25', 'SIGHTING_COMPLETE');
    const timed = registerModule('P25');
    await expect(timed.handlers.startMatch({ competitionId: COMPETITION_ID, durationSeconds: 60 })).rejects.toThrow(
      new Error('Timed-target competition P25 must not use a generic MATCH timer'),
    );
    competitionOf('AR60', 'SIGHTING_COMPLETE');
    await expect(registerModule('AR60').handlers.startMatch({ competitionId: COMPETITION_ID })).rejects.toThrow(
      new Error('Competition type AR60 requires a generic MATCH timer duration'),
    );

    competitionOf('AR60', 'MATCH');
    await expect(registerModule('AR60').handlers.startTimedTarget(target)).rejects.toThrow(
      new Error('Competition type AR60 has no timed target program'),
    );
    competitionOf('P25', 'MATCH');
    await expect(timed.handlers.startTimedTarget({ ...target, stageIndex: 9 })).rejects.toThrow(
      new Error('Timed target position 9:0 is not configured'),
    );
    await expect(timed.handlers.startTimedTarget({ ...target, programId: 'P25_MATCH_RAPID_3_7' })).rejects.toThrow(
      new Error('Timed target program P25_MATCH_RAPID_3_7 does not match MATCH at 1:0'),
    );

    await expect(timed.startQualificationRecoveryTransport({ ...recovery, stageIndex: 9 })).rejects.toThrow(
      new Error('Qualification recovery position 9:0 is not configured'),
    );
    await expect(
      timed.startQualificationRecoveryTransport({ ...recovery, expectedMatchProgramId: 'P25_MATCH_RAPID_3_7' }),
    ).rejects.toThrow(new Error('Recovery program P25_MATCH_RAPID_3_7 does not match 1:0'));
    await expect(
      timed.startQualificationRecoveryTransport({ ...recovery, expectedSeriesShotLimit: 4 }),
    ).rejects.toThrow(new Error('Recovery shot limit 4 does not match 1:0'));
    await expect(timed.applyQualificationRecoverySettlementTransport(settlement)).rejects.toThrow(
      new Error('KEEP_RECORDED_SERIES requires every series shot to be recorded'),
    );
    competitionOf('P25', 'MATCH', 'Final');
    await expect(timed.startQualificationRecoveryTransport(recovery)).rejects.toThrow(
      new Error('Qualification recovery requires a Qualification competition'),
    );
    competitionOf('AR60', 'MATCH');
    await expect(registerModule('AR60').startQualificationRecoveryTransport(recovery)).rejects.toThrow(
      new Error('Competition type AR60 has no Qualification recovery capability'),
    );
    getSnapshot.mockReturnValue({ competitions: [] });
    await expect(timed.handlers.startMatch({ competitionId: COMPETITION_ID })).rejects.toThrow(
      new Error(`Competition not found: ${COMPETITION_ID}`),
    );
    await expect(timed.handlers.getStartReadiness({ competitionId: COMPETITION_ID, phase: 'MATCH' })).rejects.toThrow(
      new Error('Competition not found'),
    );
    expect(startMatchDirector).not.toHaveBeenCalled();
    expect(startTimedTargetDirector).not.toHaveBeenCalled();
    expect(startQualificationRecoveryDirector).not.toHaveBeenCalled();
    expect(settleQualificationRecoveryDirector).not.toHaveBeenCalled();
  });

  it('registers score adjudication as a separate recovery transport command', async () => {
    const { applyQualificationRecoveryTransport } = registerModule('P25');
    const input = {
      competitionId: COMPETITION_ID,
      laneId: '22222222-2222-4222-8222-222222222222',
      runId: '33333333-3333-4333-8333-333333333333',
      appliedBy: 'Jury Member B',
      statement: 'The completed recovery evidence was checked and may be scored.',
      appliedAt: '2026-09-03T00:03:01.000Z',
    };

    await applyQualificationRecoveryTransport(input);

    expect(applyQualificationRecoveryDirector).toHaveBeenCalledWith(input);
  });

  it('registers no-fire settlement as a separate recovery transport command', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [
        {
          competitionId: COMPETITION_ID,
          competitionTypeId: 'P25',
          roundName: 'Qualification',
          phase: 'MATCH',
        },
      ],
      lastCommand: null,
    });
    const { applyQualificationRecoverySettlementTransport } = registerModule('P25');
    const input = {
      competitionId: COMPETITION_ID,
      laneId: '22222222-2222-4222-8222-222222222222',
      decisionId: '33333333-3333-4333-8333-333333333333',
      interruptionId: '44444444-4444-4444-8444-444444444444',
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
      expectedSeriesShotLimit: 5,
      expectedRecordedShots: 5,
      treatment: 'KEEP_RECORDED_SERIES' as const,
      decisionOfficialName: 'Jury Member A',
      decisionRuleReference: 'ISSF 8.8.1(c-d)',
      decidedAt: '2026-09-03T00:02:00.000Z',
      appliedBy: 'Jury Member B',
      statement: 'The full recorded series was checked and retained.',
      appliedAt: '2026-09-03T00:03:01.000Z',
    };

    await applyQualificationRecoverySettlementTransport(input);

    expect(settleQualificationRecoveryDirector).toHaveBeenCalledWith(input);
  });
});

describe('mqttModule firing-point projection', () => {
  it('emits Qualification recovery state and shot observations for the independent audit workflow', () => {
    const { emitEvent } = registerModule('P25');
    const state = { runId: '33333333-3333-4333-8333-333333333333' };
    const shot = { shotId: '44444444-4444-4444-8444-444444444444' };
    if (!directorCallbacks.onQualificationRecoveryStateObserved) {
      throw new Error('Qualification recovery state callback was not registered');
    }
    if (!directorCallbacks.onQualificationRecoveryShotObserved) {
      throw new Error('Qualification recovery shot callback was not registered');
    }

    directorCallbacks.onQualificationRecoveryStateObserved(state, JSON.stringify(state));
    directorCallbacks.onQualificationRecoveryShotObserved(shot, JSON.stringify(shot));

    expect(emitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'QualificationRecoveryStateObserved', state }),
    );
    expect(emitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'QualificationRecoveryShotObserved', shot }),
    );
  });

  it('lets a connected replacement use the alias number of an offline Lane', () => {
    const offlineLaneId = '44444444-4444-4444-8444-444444444444';
    const replacementLaneId = '55555555-5555-4555-8555-555555555555';
    const { emitEvent } = registerModule('BR60S');
    if (!directorCallbacks.onStateChanged) throw new Error('Director callback was not registered');

    directorCallbacks.onStateChanged({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: null,
      competitions: [],
      lastCommand: null,
      lanes: [
        {
          laneId: offlineLaneId,
          laneAlias: 'Lane 1',
          hardware: { connection: { status: 'offline' } },
        },
        {
          laneId: replacementLaneId,
          laneAlias: 'Lane 1',
          hardware: { connection: { status: 'connected' } },
        },
      ],
    });

    expect(emitEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MqttControlStateChanged',
        snapshot: expect.objectContaining({
          lanes: [
            expect.objectContaining({ laneId: offlineLaneId, firingPointNumber: null }),
            expect.objectContaining({ laneId: replacementLaneId, firingPointNumber: 1 }),
          ],
        }),
      }),
    );
  });
});

describe('mqttModule finishCompetition', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'BR60S', phase: 'MATCH' }],
      lastCommand: null,
    });
    finishCompetition.mockResolvedValue({
      commandId: '33333333-3333-4333-8333-333333333333',
      action: 'finish-competition',
      success: true,
      lanes: [],
    });
  });

  it('rejects a mismatched result event before sending the finish command', async () => {
    const { handlers, queryEvent } = registerModule('BP60');

    await expect(
      handlers.finishCompetition({
        competitionId: COMPETITION_ID,
        resultContext: { eventId: EVENT_ID, relayNumber: 1 },
      }),
    ).rejects.toThrow(/uses competition type BP60.*active competition uses BR60S/);

    expect(queryEvent).toHaveBeenCalledWith(expect.anything(), { eventId: EVENT_ID });
    expect(finishCompetition).not.toHaveBeenCalled();
  });

  it('starts finishing after a matching result event passes validation', async () => {
    const { handlers } = registerModule('BR60S');

    await handlers.finishCompetition({
      competitionId: COMPETITION_ID,
      resultContext: { eventId: EVENT_ID, relayNumber: 1 },
    });

    expect(finishCompetition).toHaveBeenCalledWith({
      competitionId: COMPETITION_ID,
      beforeCleanup: expect.any(Function),
      beforeDataClear: expect.any(Function),
    });
  });

  it('rejects result publication before the match starts', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [{ competitionId: COMPETITION_ID, competitionTypeId: 'BR60S', phase: 'SIGHTING' }],
      lastCommand: null,
    });
    const { handlers, publishResults, queryEvent } = registerModule('BR60S');

    await expect(
      handlers.finishCompetition({
        competitionId: COMPETITION_ID,
        resultContext: { eventId: EVENT_ID, relayNumber: 1 },
      }),
    ).rejects.toThrow(`Cannot publish results while competition ${COMPETITION_ID} is in phase SIGHTING`);

    expect(queryEvent).not.toHaveBeenCalled();
    expect(publishResults).not.toHaveBeenCalled();
    expect(finishCompetition).not.toHaveBeenCalled();
  });

  it('keeps finishing recoverable when the selected result event was deleted', async () => {
    const { handlers, publishResults, queryEvent } = registerModule(null);
    finishCompetition.mockImplementationOnce(async ({ beforeCleanup }) => {
      expect(await beforeCleanup([])).toBe(false);
      return {
        commandId: '33333333-3333-4333-8333-333333333333',
        action: 'finish-competition',
        success: true,
        lanes: [],
      };
    });

    const response = await handlers.finishCompetition({
      competitionId: COMPETITION_ID,
      resultContext: { eventId: EVENT_ID, relayNumber: 1 },
    });

    expect(queryEvent).toHaveBeenCalledWith(expect.anything(), { eventId: EVENT_ID });
    expect(publishResults).toHaveBeenCalled();
    expect(response).toMatchObject({
      success: true,
      resultPublication: { savedCount: 0, errors: [`Event ${EVENT_ID} not found`] },
    });
  });

  it('finishes without a result snapshot barrier when no result event was selected', async () => {
    const { handlers, queryEvent } = registerModule('BR60S');

    await handlers.finishCompetition({ competitionId: COMPETITION_ID });

    expect(queryEvent).not.toHaveBeenCalled();
    expect(finishCompetition).toHaveBeenCalledWith({
      competitionId: COMPETITION_ID,
      beforeDataClear: expect.any(Function),
    });
  });

  it('passes the independent competition-data guard into cleanup', async () => {
    const { handlers, assertCompetitionDataAllowed } = registerModule('BR60S');
    finishCompetition.mockImplementationOnce(async ({ beforeDataClear }) => {
      beforeDataClear();
      return {
        commandId: '33333333-3333-4333-8333-333333333333',
        action: 'finish-competition',
        success: true,
        lanes: [],
      };
    });

    await handlers.finishCompetition({ competitionId: COMPETITION_ID });

    expect(assertCompetitionDataAllowed).toHaveBeenCalledWith({
      operation: 'CLEAR_COMPETITION_DATA',
      competitionId: COMPETITION_ID,
    });
  });

  it('does not repeat result validation after cleanup preparation was persisted', async () => {
    getSnapshot.mockReturnValue({
      connected: true,
      brokerUrl: 'mqtt://localhost:1883',
      activeCompetitionId: COMPETITION_ID,
      lanes: [],
      competitions: [
        {
          competitionId: COMPETITION_ID,
          competitionTypeId: 'BR60S',
          cleanupPreparedAt: '2026-08-27T00:00:00.000Z',
        },
      ],
      lastCommand: null,
    });
    const { handlers, queryEvent } = registerModule('BP60');

    await handlers.finishCompetition({
      competitionId: COMPETITION_ID,
      resultContext: { eventId: EVENT_ID, relayNumber: 1 },
    });

    expect(queryEvent).not.toHaveBeenCalled();
    expect(finishCompetition).toHaveBeenCalledWith({
      competitionId: COMPETITION_ID,
      beforeCleanup: expect.any(Function),
      beforeDataClear: expect.any(Function),
    });
  });
});
