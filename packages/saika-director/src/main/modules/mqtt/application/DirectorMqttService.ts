// SPDX-License-Identifier: MIT
import { ProbeClockCommandSchema } from '@sasakiuri/saika-protocol/commands';
import type { FinalFiringContext, FinalFiringTransportInput } from '@/main/modules/final-recovery-firing';
import type { CompetitionStartIssue } from '@/main/shared-infra/operations/CompetitionStartReadiness';
import { KeyedOperationQueue } from '@/main/shared-infra/operations/KeyedOperationQueue';
import { CompetitionCuePayloadSchema, type CompetitionCuePayload } from '@sasakiuri/saika-protocol/CompetitionCue';
import type { MalfunctionFiringEvidencePayload } from '@sasakiuri/saika-protocol/MalfunctionFiring';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';
import { Logger } from '@/shared/logging';

import { ClockQualityPolicy, type IClockQualityPolicy } from '../domain/ClockQualityPolicy';
import type { FiringBoundarySignal } from '../domain/IFiringWindowJournal';
import type { IMqttTransport } from '../domain/IMqttTransport';
import type { LaneTimingEvidencePolicy } from '../domain/LaneTimingEvidencePolicy';
import type { ITimedTargetReadinessPolicy } from '../domain/TimedTargetReadinessPolicy';

import { CompetitionExpiryScheduler } from './CompetitionExpiryScheduler';
import { CompetitionFinishCommands, type FinishCompetitionInput } from './CompetitionFinishCommands';
import {
  CompetitionMembershipCommands,
  type AssignAthleteInput,
  type LaneMembershipInput,
  type ResetSessionInput,
} from './CompetitionMembershipCommands';
import { CompetitionStateRegistry } from './CompetitionStateRegistry';
import {
  CompetitionTimerCommands,
  type AdvanceSeriesInput,
  type CompetitionInput,
  type StartMatchInput,
  type StartSightingInput,
} from './CompetitionTimerCommands';
import { createDirectorCommandPort, type DirectorCommandPort } from './DirectorCommandPort';
import { DirectorLaneReadiness } from './DirectorLaneReadiness';
import { DirectorMqttConnection } from './DirectorMqttConnection';
import { DirectorMqttReceiver } from './DirectorMqttReceiver';
import { DirectorMqttState } from './DirectorMqttState';
import type {
  ApplyQualificationRecoveryInput,
  CancelQualificationRecoveryInput,
  CommandExecutionResult,
  CreateCompetitionInput,
  DirectorLaneSnapshot,
  DirectorMqttCallbacks,
  DirectorMqttOptions,
  LaneClockProbeResult,
  MqttControlSnapshot,
  SettleQualificationRecoveryInput,
  StartQualificationRecoveryInput,
} from './DirectorMqttTypes';
import {
  FinalCompetitionCommands,
  type CompetitionLaneInput,
  type RetireFinalistInput,
  type StartShootOffInput,
  type StopShootOffInput,
} from './FinalCompetitionCommands';
import { LaneHardwareMonitor } from './LaneHardwareMonitor';
import { MqttCommandDispatcher, type PublishCommandOptions } from './MqttCommandDispatcher';
import { QualificationRecoveryCommands } from './QualificationRecoveryCommands';
import {
  RangeInterruptionCommands,
  type LaneInterruptionInput,
  type LaneTimerResumeInput,
  type RangeInterruptionInput,
  type RangeTimerResumeInput,
} from './RangeInterruptionCommands';
import { RangeSafetyCommands, type SafetyStopClearanceInput, type SafetyStopInput } from './RangeSafetyCommands';
import { ReserveLaneTransferCommands, type ReserveLaneTransferInput } from './ReserveLaneTransferCommands';
import {
  TimedTargetCommands,
  type CancelTimedTargetInput,
  type RecordTimedTargetUnloadInput,
  type StartTimedTargetInput,
} from './TimedTargetCommands';

const logger = Logger.create('DirectorMqttService');

/** The operation also takes the membership queue, which orders every change of Lane membership. */
const CHANGES_MEMBERSHIP = true;

function competitionQueueKeys(competitionId: string, changesMembership: boolean): string[] {
  return [`competition:${competitionId}`, ...(changesMembership ? ['competition-membership'] : [])];
}

/**
 * Coordinates Director's MQTT control: wires the broker session to the read model, runs each control
 * workflow inside its operation queue and publishes the control snapshot.
 */
export class DirectorMqttService {
  private readonly transport: IMqttTransport;
  private readonly commands: DirectorCommandPort;
  private readonly callbacks: DirectorMqttCallbacks;
  private readonly connection: DirectorMqttConnection;
  private readonly receiver: DirectorMqttReceiver;
  private readonly state: DirectorMqttState;
  private readonly competitions: CompetitionStateRegistry;
  private readonly commandDispatcher: MqttCommandDispatcher;
  private lastCommand: CommandExecutionResult | null = null;
  private readonly hardwareMonitor: LaneHardwareMonitor;
  private readonly operations = new KeyedOperationQueue();
  private readonly expiry: CompetitionExpiryScheduler;
  private readonly readiness: DirectorLaneReadiness;
  private readonly membership: CompetitionMembershipCommands;
  private readonly timers: CompetitionTimerCommands;
  private readonly finish: CompetitionFinishCommands;
  private readonly qualificationRecovery: QualificationRecoveryCommands;
  private readonly safety: RangeSafetyCommands;
  private readonly interruptions: RangeInterruptionCommands;
  private readonly reserveTransfers: ReserveLaneTransferCommands;
  private readonly timedTargets: TimedTargetCommands;
  private readonly finals: FinalCompetitionCommands;

  constructor(
    options: DirectorMqttOptions,
    callbacks: DirectorMqttCallbacks = {},
    transport: IMqttTransport,
    clockQualityPolicy: IClockQualityPolicy = new ClockQualityPolicy(),
  ) {
    const commandTimeoutMs = options.commandTimeoutMs ?? 10_000;
    const startDelayMs = options.startDelayMs ?? 3_000;
    this.callbacks = callbacks;
    this.transport = transport;
    this.state = new DirectorMqttState(commandTimeoutMs, () => this.emitStateChanged());
    this.commandDispatcher = new MqttCommandDispatcher(transport, commandTimeoutMs, {
      onCompleted: (result) => this.setLastCommand(result),
      onProgress: () => this.emitStateChanged(),
      onError: (error) => this.handleError(error),
      onDebugLog: (message) => this.log(message),
    });
    this.hardwareMonitor = new LaneHardwareMonitor(this.state);
    this.expiry = new CompetitionExpiryScheduler({
      state: this.state,
      isConnected: () => this.connection.isConnected(),
      runCompetitionOperation: (competitionId, operation) =>
        this.operations.run(competitionQueueKeys(competitionId, false), operation),
      publishExpiry: (competitionId, fields) => this.timers.publishBroadcast(competitionId, 'timer-expired', fields),
      clearActiveTimer: (state) => this.competitions.retainCompetitionState(state, { activeTimer: undefined }),
      onError: (error) => this.handleError(error),
    });
    this.connection = new DirectorMqttConnection(transport, options, {
      onMessage: (topic, payload) => this.receiver.handleMessage(topic, payload),
      onSessionReset: () => this.resetBrokerState(),
      onDisconnecting: () => this.stopBrokerScopedWork(),
      onReady: () => this.expiry.restoreAll(),
      onStateChanged: () => this.emitStateChanged(),
      onError: (error) => this.handleError(error),
      onDebugLog: (message) => this.log(message),
    });
    this.readiness = new DirectorLaneReadiness(
      { isReady: () => this.connection.ready, getHardware: (laneId) => this.state.getLane(laneId)?.hardware },
      clockQualityPolicy,
    );
    this.competitions = new CompetitionStateRegistry({
      state: this.state,
      readiness: this.readiness,
      expiry: this.expiry,
      connection: this.connection,
      transport,
      callbacks,
      onStateChanged: () => this.emitStateChanged(),
    });
    this.commands = createDirectorCommandPort(options.directorId, (command) => this.publishCommand(command));
    const onResult = (result: CommandExecutionResult) => this.setLastCommand(result);
    const log = (message: string) => this.log(message);
    this.membership = new CompetitionMembershipCommands(this.commands, this.competitions, {
      clearCompetitionShotHistory: (competitionId, laneId) =>
        this.state.clearCompetitionShotHistory(competitionId, laneId),
      onResult,
    });
    this.timers = new CompetitionTimerCommands(
      this.commands,
      this.competitions,
      { deadlines: this.expiry, onFiringBoundary: (boundary) => this.emitFiringBoundary(boundary) },
      startDelayMs,
    );
    this.finish = new CompetitionFinishCommands(this.competitions, {
      callbacks,
      deadlines: this.expiry,
      snapshots: this.state,
      timers: this.timers,
      membership: this.membership,
      onResult,
    });
    this.qualificationRecovery = new QualificationRecoveryCommands(this.commands, this.competitions, startDelayMs);
    this.safety = new RangeSafetyCommands(this.commands, {
      hasLane: (laneId) => Boolean(this.state.getLane(laneId)),
      onResult,
      log,
    });
    this.interruptions = new RangeInterruptionCommands(
      this.commands,
      this.competitions,
      { onResult, log },
      startDelayMs,
    );
    this.reserveTransfers = new ReserveLaneTransferCommands(this.commands, this.competitions);
    this.timedTargets = new TimedTargetCommands(this.commands, this.competitions, this.state, startDelayMs);
    this.finals = new FinalCompetitionCommands(this.commands, this.competitions, startDelayMs);
    this.receiver = new DirectorMqttReceiver({
      onHardwareState: (state) => {
        const wasConnected = this.state.getLane(state.laneId)?.hardware?.connection.status === 'connected';
        const effectiveState = this.hardwareMonitor.observe(state);
        this.state.updateLane(state.laneId, {
          laneAlias: state.laneAlias,
          hardware: effectiveState,
          lastSeenAt: state.publishedAt,
        });
        if (!wasConnected && effectiveState.connection.status === 'connected') this.expiry.retryForLane(state.laneId);
      },
      onCompetitionState: (state) => this.competitions.observe(state),
      onCompetitionCleared: (competitionId) => this.competitions.forget(competitionId),
      onLaneUpdate: (laneId, patch) => this.state.updateLane(laneId, patch),
      onCompetitionLaneUpdate: (competitionId, laneId, patch, lastSeenAt) =>
        this.state.updateCompetitionLane(competitionId, laneId, patch, lastSeenAt),
      onCompetitionShot: (shot, payloadJson) => {
        this.callbacks.onCompetitionShotObserved?.(shot, payloadJson);
        if (!this.state.rememberShot(shot.shotId)) return;
        this.state.rememberCompetitionShot(shot);
        this.state.updateCompetitionLane(
          shot.competitionId,
          shot.laneId,
          { lastCompetitionShot: shot },
          shot.publishedAt,
        );
      },
      onCompetitionShootOffShotObserved: (shot, payloadJson) =>
        this.callbacks.onCompetitionShootOffShotObserved?.(shot, payloadJson),
      onQualificationRecoveryStateObserved: (state, payloadJson) =>
        this.callbacks.onQualificationRecoveryStateObserved?.(state, payloadJson),
      onQualificationRecoveryShotObserved: (shot, payloadJson) =>
        this.callbacks.onQualificationRecoveryShotObserved?.(shot, payloadJson),
      isRegisteredEvidenceSource: (id, lane) => this.state.getCompetition(id)?.laneIds.includes(lane) ?? false,
      onPendingObservation: (input) => this.callbacks.onPendingObservation?.(input),
      onShotObservationEvidenceObserved: (evidence, payloadJson) =>
        this.callbacks.onShotObservationEvidenceObserved?.(evidence, payloadJson),
      onAcknowledgement: (topic, acknowledgement) => this.commandDispatcher.acknowledge(topic, acknowledgement),
      onDebugLog: (message) => this.log(message),
    });
  }

  setClockQualityPolicy(policy: IClockQualityPolicy): void {
    this.readiness.setClockQualityPolicy(policy);
  }

  setTimedTargetReadinessPolicy(policy: ITimedTargetReadinessPolicy): void {
    this.readiness.setTimedTargetReadinessPolicy(policy);
  }

  setTimingEvidencePolicy(policy: LaneTimingEvidencePolicy): void {
    this.readiness.setTimingEvidencePolicy(policy);
  }

  getTimingEvidenceStartIssues(laneIds: readonly string[]): CompetitionStartIssue[] {
    return this.readiness.getTimingEvidenceStartIssues(laneIds);
  }

  getTimedTargetStartIssues(laneIds: readonly string[]): CompetitionStartIssue[] {
    return this.readiness.getTimedTargetStartIssues(laneIds);
  }

  getClockStartIssues(laneIds: readonly string[]): CompetitionStartIssue[] {
    return this.readiness.getClockStartIssues(laneIds);
  }

  async publishCompetitionCue(payload: CompetitionCuePayload): Promise<CompetitionCuePayload> {
    this.connection.assertConnected();
    this.competitions.requireCompetition(payload.competitionId);
    payload.targetLaneIds?.forEach((laneId) => this.competitions.requireCompetitionLane(payload.competitionId, laneId));
    const validated = CompetitionCuePayloadSchema.parse(payload);
    await this.transport.publish(mqttTopics.competitionCue(validated.competitionId), JSON.stringify(validated), {
      qos: 1,
      retain: true,
    });
    return validated;
  }

  async clearCompetitionCue(competitionId: string): Promise<void> {
    this.connection.assertConnected();
    this.competitions.requireCompetition(competitionId);
    await this.transport.publish(mqttTopics.competitionCue(competitionId), '', { qos: 1, retain: true });
  }

  async probeLaneClock(laneId: string): Promise<LaneClockProbeResult> {
    this.connection.assertConnected();
    if (!this.state.getLane(laneId)) throw new Error(`Lane not found: ${laneId}`);
    const directorSentAt = new Date();
    const command = ProbeClockCommandSchema.parse(
      this.commands.commandBase({ directorSentAt: directorSentAt.toISOString() }),
    );
    const result = await this.commands.publishLaneCommand(laneId, 'probe-clock', command);
    return this.readiness.recordClockProbe(laneId, directorSentAt, result);
  }

  // Control operations, each with the queue it runs in. Competition operations queue per competition;
  // those that change Lane membership also take the membership queue. Safety STOP and clearance use their
  // own queue, so a STOP is sent while a competition command awaits acknowledgement.

  /** Activates a competition-independent safety latch on every selected Lane. */
  readonly activateSafetyStop = this.inSafetyQueue((input: SafetyStopInput) => this.safety.activateSafetyStop(input));
  readonly clearSafetyStop = this.inSafetyQueue((input: SafetyStopClearanceInput) =>
    this.safety.clearSafetyStop(input),
  );

  readonly joinCompetition = this.inCompetitionQueue(
    (input: LaneMembershipInput) => this.membership.joinCompetition(input),
    CHANGES_MEMBERSHIP,
  );
  readonly leaveCompetition = this.inCompetitionQueue(
    (input: LaneMembershipInput) => this.membership.leaveCompetition(input),
    CHANGES_MEMBERSHIP,
  );
  readonly assignAthlete = this.inCompetitionQueue((input: AssignAthleteInput) => this.membership.assignAthlete(input));
  readonly resetSession = this.inCompetitionQueue((input: ResetSessionInput) => this.membership.resetSession(input));
  readonly finishCompetition = this.inCompetitionQueue(
    (input: FinishCompetitionInput) => this.finish.finishCompetition(input),
    CHANGES_MEMBERSHIP,
  );

  readonly startSighting = this.inCompetitionQueue((input: StartSightingInput) => this.timers.startSighting(input));
  readonly endSighting = this.inCompetitionQueue((input: CompetitionInput) => this.timers.endSighting(input));
  readonly stopActiveTimer = this.inCompetitionQueue((input: CompetitionInput) => this.timers.stopActiveTimer(input));
  readonly startMatch = this.inCompetitionQueue((input: StartMatchInput) => this.timers.startMatch(input));
  readonly advanceSeries = this.inCompetitionQueue((input: AdvanceSeriesInput) => this.timers.advanceSeries(input));

  readonly startTimedTarget = this.inCompetitionQueue((input: StartTimedTargetInput) =>
    this.timedTargets.startTimedTarget(input),
  );
  readonly recordTimedTargetUnload = this.inCompetitionQueue((input: RecordTimedTargetUnloadInput) =>
    this.timedTargets.recordTimedTargetUnload(input),
  );
  readonly cancelTimedTarget = this.inCompetitionQueue((input: CancelTimedTargetInput) =>
    this.timedTargets.cancelTimedTarget(input),
  );

  readonly pauseLaneTimer = this.inCompetitionQueue((input: LaneInterruptionInput) =>
    this.interruptions.pauseLaneTimer(input),
  );
  /**
   * Fans out a range STOP as lane-addressed commands. Each Lane has an independent acknowledgement, so a
   * partial range operation is visible and retryable.
   */
  readonly pauseRangeTimers = this.inCompetitionQueue((input: RangeInterruptionInput) =>
    this.interruptions.pauseRangeTimers(input),
  );
  readonly resumeLaneTimer = this.inCompetitionQueue((input: LaneTimerResumeInput) =>
    this.interruptions.resumeLaneTimer(input),
  );
  readonly resumeRangeTimers = this.inCompetitionQueue((input: RangeTimerResumeInput) =>
    this.interruptions.resumeRangeTimers(input),
  );
  readonly resumeLaneMatch = this.inCompetitionQueue((input: LaneInterruptionInput) =>
    this.interruptions.resumeLaneMatch(input),
  );
  readonly resumeRangeMatch = this.inCompetitionQueue((input: RangeInterruptionInput) =>
    this.interruptions.resumeRangeMatch(input),
  );

  /**
   * Executes one firing phase from an official Qualification recovery decision. Recommendation, score
   * credit and ordinary series mutation remain outside this transport boundary.
   */
  readonly startQualificationRecovery = this.inCompetitionQueue((input: StartQualificationRecoveryInput) =>
    this.qualificationRecovery.startQualificationRecovery(input),
  );
  readonly cancelQualificationRecovery = this.inCompetitionQueue((input: CancelQualificationRecoveryInput) =>
    this.qualificationRecovery.cancelQualificationRecovery(input),
  );
  readonly applyQualificationRecovery = this.inCompetitionQueue((input: ApplyQualificationRecoveryInput) =>
    this.qualificationRecovery.applyQualificationRecovery(input),
  );
  readonly settleQualificationRecovery = this.inCompetitionQueue((input: SettleQualificationRecoveryInput) =>
    this.qualificationRecovery.settleQualificationRecovery(input),
  );

  readonly retireFinalist = this.inCompetitionQueue((input: RetireFinalistInput) => this.finals.retireFinalist(input));
  readonly startShootOff = this.inCompetitionQueue((input: StartShootOffInput) => this.finals.startShootOff(input));
  readonly stopShootOff = this.inCompetitionQueue((input: StopShootOffInput) => this.finals.stopShootOff(input));
  executeFinalFiring(input: FinalFiringTransportInput): Promise<MalfunctionFiringEvidencePayload> {
    return this.operations.run(competitionQueueKeys(input.request.competitionId, false), () =>
      this.finals.executeFinalFiring(input),
    );
  }

  readonly transferReserveLane = this.inCompetitionQueue((input: ReserveLaneTransferInput) =>
    this.reserveTransfers.transferReserveLane(input),
  );

  connect(brokerUrl: string): Promise<void> {
    return this.connection.connect(brokerUrl);
  }

  disconnect(): Promise<void> {
    return this.connection.disconnect();
  }

  getCompetition(competitionId: string): CompetitionStatePayload | undefined {
    return this.state.getCompetition(competitionId);
  }

  getLane(laneId: string): DirectorLaneSnapshot | undefined {
    return this.state.getLane(laneId);
  }

  getSnapshot(): MqttControlSnapshot {
    return {
      connected: this.connection.isConnected(),
      brokerUrl: this.connection.brokerUrl,
      activeCompetitionId: this.competitions.activeCompetitionId,
      lanes: this.state
        .getLanes()
        .sort((a, b) => (a.laneAlias || a.laneId).localeCompare(b.laneAlias || b.laneId, 'ja', { numeric: true })),
      competitions: this.state.getCompetitions().sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)),
      lastCommand: this.lastCommand,
    };
  }

  getFinalFiringContext(input: CompetitionLaneInput): FinalFiringContext {
    return this.finals.getFinalFiringContext(input);
  }

  createCompetition(input: CreateCompetitionInput): Promise<CompetitionStatePayload> {
    const competitionId = input.competitionId ?? crypto.randomUUID();
    return this.operations.run(competitionQueueKeys(competitionId, input.laneIds.length > 0), () =>
      this.membership.createCompetition(input, competitionId),
    );
  }

  /** Runs each call in the queue of the competition its input names. */
  private inCompetitionQueue<Input extends { readonly competitionId: string }, Result>(
    run: (input: Input) => Promise<Result>,
    changesMembership = false,
  ): (input: Input) => Promise<Result> {
    return (input) =>
      this.operations.run(competitionQueueKeys(input.competitionId, changesMembership), () => run(input));
  }

  private inSafetyQueue<Input, Result>(run: (input: Input) => Promise<Result>): (input: Input) => Promise<Result> {
    return (input) => this.operations.run(['range-safety'], () => run(input));
  }

  private publishCommand(options: PublishCommandOptions): Promise<CommandExecutionResult> {
    this.connection.assertConnected();
    return this.commandDispatcher.publish(options);
  }

  private emitFiringBoundary(boundary: FiringBoundarySignal): void {
    try {
      this.callbacks.onFiringBoundary?.(boundary);
    } catch (error) {
      logger.error(`Failed to record ${boundary.sourceAction} firing boundary:`, error);
    }
  }

  /** Stops expiry timers, heartbeat expiry and pending acknowledgements of the current broker session. */
  private stopBrokerScopedWork(): void {
    this.expiry.stop();
    this.hardwareMonitor.clear();
    this.commandDispatcher.cancelPending();
  }

  private resetBrokerState(): void {
    this.stopBrokerScopedWork();
    this.competitions.reset();
    this.state.reset();
    this.readiness.reset();
    this.lastCommand = null;
    this.callbacks.onSessionReset?.();
  }

  private setLastCommand(result: CommandExecutionResult): void {
    this.lastCommand = result;
    this.emitStateChanged();
  }

  private emitStateChanged(): void {
    this.callbacks.onStateChanged?.(this.getSnapshot());
  }

  private handleError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    logger.logError('MQTT error', error instanceof Error ? error : new Error(message));
    this.callbacks.onError?.(message);
  }

  private log(message: string): void {
    logger.info(message);
  }
}
