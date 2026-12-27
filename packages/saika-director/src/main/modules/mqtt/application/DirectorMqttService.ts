// SPDX-License-Identifier: Apache-2.0
import type { RetireFinalistTransportInput } from '@/main/modules/final-control';
import type { ReserveLaneTransferInput } from '@/main/modules/reserve-lane-transfers';
import type { FinalFiringContext, FinalFiringTransportInput } from '@/main/modules/final-recovery-firing';
import type {
  ApplyQualificationRecoverySettlementTransportInput,
  ApplyQualificationRecoveryTransportInput,
  CancelQualificationRecoveryTransportInput,
  LaneInterruptionTarget,
  RangeInterruptionTarget,
  StartQualificationRecoveryTransportInput,
} from '@/main/modules/range-interruptions';
import type { CompetitionStartIssue } from '@/main/shared-infra/operations/CompetitionStartReadiness';
import { KeyedOperationQueue } from '@/main/shared-infra/operations/KeyedOperationQueue';
import type { CompetitionCuePayload } from '@sasakiuri/saika-protocol/CompetitionCue';
import type { MalfunctionFiringEvidencePayload } from '@sasakiuri/saika-protocol/MalfunctionFiring';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';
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
  CommandExecutionResult,
  CreateCompetitionInput,
  DirectorLaneSnapshot,
  DirectorMqttCallbacks,
  DirectorMqttOptions,
  LaneClockProbeResult,
  MqttControlSnapshot,
} from './DirectorMqttTypes';
import {
  FinalCompetitionCommands,
  type CompetitionLaneInput,
  type StartShootOffInput,
  type StopShootOffInput,
} from './FinalCompetitionCommands';
import { LaneHardwareMonitor } from './LaneHardwareMonitor';
import { MqttCommandDispatcher, type PublishCommandOptions } from './MqttCommandDispatcher';
import { QualificationRecoveryCommands } from './QualificationRecoveryCommands';
import {
  RangeInterruptionCommands,
  type LaneTimerResumeInput,
  type RangeTimerResumeInput,
} from './RangeInterruptionCommands';
import { RangeSafetyCommands, type SafetyStopClearanceInput, type SafetyStopInput } from './RangeSafetyCommands';
import { ReserveLaneTransferCommands } from './ReserveLaneTransferCommands';
import {
  TimedTargetCommands,
  type CancelTimedTargetInput,
  type RecordTimedTargetUnloadInput,
  type StartTimedTargetInput,
} from './TimedTargetCommands';

const logger = Logger.create('DirectorMqttService');
const laneOrder = new Intl.Collator('ja', { numeric: true });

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
        // Every delivery is journaled; only the first one enters the read model.
        this.callbacks.onCompetitionShotObserved?.(shot, payloadJson);
        this.state.observeCompetitionShot(shot);
      },
      observations: callbacks,
      isRegisteredEvidenceSource: (id, lane) => this.state.getCompetition(id)?.laneIds.includes(lane) ?? false,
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

  async probeLaneClock(laneId: string): Promise<LaneClockProbeResult> {
    this.connection.assertConnected();
    if (!this.state.getLane(laneId)) throw new Error(`Lane not found: ${laneId}`);
    const directorSentAt = new Date();
    const command = this.commands.command('probe-clock', { directorSentAt: directorSentAt.toISOString() });
    const result = await this.commands.publishLaneCommand(laneId, command);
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

  // The retained Final cue shares the competition queue, so finishing clears a cue published before it
  // and a cue published after it finds no competition.
  publishCompetitionCue(cue: CompetitionCuePayload, assertReady?: () => void): Promise<CompetitionCuePayload> {
    return this.operations.run(competitionQueueKeys(cue.competitionId, false), () => {
      assertReady?.();
      return this.competitions.publishCue(cue);
    });
  }

  readonly clearCompetitionCue = this.inCompetitionQueue((input: CompetitionInput) =>
    this.competitions.clearCue(input.competitionId),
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

  readonly pauseLaneTimer = this.inCompetitionQueue((input: LaneInterruptionTarget) =>
    this.interruptions.pauseLaneTimer(input),
  );
  /**
   * Fans out a range STOP as lane-addressed commands. Each Lane has an independent acknowledgement, so a
   * partial range operation is visible and retryable.
   */
  readonly pauseRangeTimers = this.inCompetitionQueue((input: RangeInterruptionTarget) =>
    this.interruptions.pauseRangeTimers(input),
  );
  readonly resumeLaneTimer = this.inCompetitionQueue((input: LaneTimerResumeInput) =>
    this.interruptions.resumeLaneTimer(input),
  );
  readonly resumeRangeTimers = this.inCompetitionQueue((input: RangeTimerResumeInput) =>
    this.interruptions.resumeRangeTimers(input),
  );
  readonly resumeLaneMatch = this.inCompetitionQueue((input: LaneInterruptionTarget) =>
    this.interruptions.resumeLaneMatch(input),
  );
  readonly resumeRangeMatch = this.inCompetitionQueue((input: RangeInterruptionTarget) =>
    this.interruptions.resumeRangeMatch(input),
  );

  /**
   * Executes one firing phase from an official Qualification recovery decision. Recommendation, score
   * credit and ordinary series mutation remain outside this transport boundary.
   */
  readonly startQualificationRecovery = this.inCompetitionQueue((input: StartQualificationRecoveryTransportInput) =>
    this.qualificationRecovery.startQualificationRecovery(input),
  );
  readonly cancelQualificationRecovery = this.inCompetitionQueue((input: CancelQualificationRecoveryTransportInput) =>
    this.qualificationRecovery.cancelQualificationRecovery(input),
  );
  readonly applyQualificationRecovery = this.inCompetitionQueue((input: ApplyQualificationRecoveryTransportInput) =>
    this.qualificationRecovery.applyQualificationRecovery(input),
  );
  readonly settleQualificationRecovery = this.inCompetitionQueue(
    (input: ApplyQualificationRecoverySettlementTransportInput) =>
      this.qualificationRecovery.settleQualificationRecovery(input),
  );

  readonly retireFinalist = this.inCompetitionQueue((input: RetireFinalistTransportInput) =>
    this.finals.retireFinalist(input),
  );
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
      lanes: this.state.getLanes().sort((a, b) => laneOrder.compare(a.laneAlias || a.laneId, b.laneAlias || b.laneId)),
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

  /** Stops expiry timers, heartbeat expiry, pending acknowledgements and snapshot waits of the current broker session. */
  private stopBrokerScopedWork(): void {
    this.expiry.stop();
    this.hardwareMonitor.clear();
    this.commandDispatcher.cancelPending();
    this.state.cancelPendingSnapshotWaits();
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
