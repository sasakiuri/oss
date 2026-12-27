// SPDX-License-Identifier: Apache-2.0
/** Handles competition-wide commands and acknowledges executing, done, or error states. */

import { commandSchemasForScope, type MqttCommandActionOf } from '@sasakiuri/saika-protocol/commands';
import { mqttTopicFilters, mqttTopics, parseMqttTopic, type ParsedMqttTopicOf } from '@sasakiuri/saika-protocol/topics';

import type {
  DirectorProgression,
  WaitForDirectorStart,
} from '@/main/modules/competition/application/DirectorProgression';
import type { DirectorShootOff } from '@/main/modules/competition/application/DirectorShootOff';
import type { DirectorTimedTarget } from '@/main/modules/competition/application/DirectorTimedTarget';
import type { LaneCompetitionStatePublisher } from '@/main/modules/mqtt/application/LaneCompetitionStatePublisher';
import type { LaneScorePublisher } from '@/main/modules/mqtt/application/LaneScorePublisher';
import { TopicSubscription } from '@/main/modules/mqtt/application/TopicSubscription';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import { laneCommandSchemas } from '@/main/modules/mqtt/domain/MqttCommandSchemas';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { timeoutDelay } from '@/main/shared-infra/timeoutDelay';

import {
  laneCommandTable,
  type CommandPreparation,
  type LaneCommandArgs,
  type LaneCommandPolicy,
  type LaneCommandProcessor,
  type ReceivedLaneCommandArgs,
} from './LaneCommandProcessor';
import { publishFinalSnapshots } from './publishFinalSnapshots';

const CLOCK_DRIFT_WARNING_THRESHOLD_MS = 5_000;
const CLOCK_DRIFT_REJECT_THRESHOLD_MS = 30_000;

interface BroadcastCommandPolicy extends LaneCommandPolicy {
  readonly requiresReady: true;
  /** Lanes missing from the command's `targetLaneIds` skip it without acknowledging. */
  readonly targeted: boolean;
  /** The command carries a Director timer, so Director clock drift is warned about or rejected. */
  readonly timer: boolean;
  /** Competition changes go through the command bus, which holds them during a pending transfer. */
  readonly whileTransferPending: 'run';
}

const BROADCAST_POLICIES = {
  'start-sighting': {
    requiresReady: true,
    targeted: true,
    timer: true,
    whileSafetyStopped: 'block',
    whileInterrupted: 'block',
    whileTransferPending: 'run',
  },
  'end-sighting': {
    requiresReady: true,
    targeted: false,
    timer: false,
    whileSafetyStopped: 'run',
    whileInterrupted: 'block',
    whileTransferPending: 'run',
  },
  'start-match': {
    requiresReady: true,
    targeted: false,
    timer: true,
    whileSafetyStopped: 'block',
    whileInterrupted: 'block',
    whileTransferPending: 'run',
  },
  'advance-series': {
    requiresReady: true,
    targeted: false,
    timer: false,
    whileSafetyStopped: 'block',
    whileInterrupted: 'block',
    whileTransferPending: 'run',
  },
  'finish-competition': {
    requiresReady: true,
    targeted: false,
    timer: false,
    whileSafetyStopped: 'run',
    whileInterrupted: 'block',
    whileTransferPending: 'run',
  },
  'timer-started': {
    requiresReady: true,
    targeted: false,
    timer: true,
    whileSafetyStopped: 'block',
    whileInterrupted: 'block',
    whileTransferPending: 'run',
  },
  'timer-expired': {
    requiresReady: true,
    targeted: false,
    timer: false,
    whileSafetyStopped: 'ignore',
    whileInterrupted: 'ignore',
    whileTransferPending: 'run',
  },
  'start-shoot-off': {
    requiresReady: true,
    targeted: true,
    timer: true,
    whileSafetyStopped: 'block',
    whileInterrupted: 'block',
    whileTransferPending: 'run',
  },
  'stop-shoot-off': {
    requiresReady: true,
    executeWhileAcknowledging: true,
    targeted: true,
    timer: false,
    whileSafetyStopped: 'run',
    whileInterrupted: 'run',
    whileTransferPending: 'run',
  },
  'start-timed-target': {
    requiresReady: true,
    targeted: true,
    timer: true,
    whileSafetyStopped: 'block',
    whileInterrupted: 'block',
    whileTransferPending: 'run',
  },
  'cancel-timed-target': {
    requiresReady: true,
    targeted: true,
    timer: false,
    whileSafetyStopped: 'run',
    whileInterrupted: 'run',
    whileTransferPending: 'run',
  },
  'record-timed-target-unload': {
    requiresReady: true,
    targeted: true,
    timer: false,
    whileSafetyStopped: 'run',
    whileInterrupted: 'run',
    whileTransferPending: 'run',
  },
} as const satisfies Record<MqttCommandActionOf<'competition'>, BroadcastCommandPolicy>;

export const BROADCAST_COMMANDS = laneCommandTable(
  commandSchemasForScope(laneCommandSchemas, 'competition'),
  BROADCAST_POLICIES,
);

type BroadcastCommand = LaneCommandArgs<typeof BROADCAST_COMMANDS>;
type ReceivedBroadcastCommand = ReceivedLaneCommandArgs<typeof BROADCAST_COMMANDS>;

type BroadcastTopic = ParsedMqttTopicOf<'competitionCommand'>;

interface PendingShootOff {
  readonly competitionId: string;
  readonly runId: string;
  readonly iteration: number;
  stopped?: Error;
}

export interface BroadcastCommandHandlerDeps {
  mqttClient: IMqttClientService;
  processor: LaneCommandProcessor;
  /** Applies the stage, series, timer and finish commands. */
  progression: DirectorProgression;
  shootOff: DirectorShootOff;
  timedTarget: DirectorTimedTarget;
  competitionStatePublisher: Pick<LaneCompetitionStatePublisher, 'publishCurrentState'>;
  scorePublisher: Pick<LaneScorePublisher, 'publishCurrentScore'>;
  laneIdentity: Pick<LaneIdentity, 'laneId'>;
}

export class BroadcastCommandHandler {
  private readonly subscription: TopicSubscription;
  /** Start times commands of the joined competition still wait for; leaving or disconnecting cancels them. */
  private readonly pendingWaits = new Set<{
    timer: ReturnType<typeof setTimeout>;
    shootOff: PendingShootOff | undefined;
    cancel: (reason: Error) => void;
  }>();
  private readonly pendingShootOffs = new Set<PendingShootOff>();

  constructor(private readonly deps: BroadcastCommandHandlerDeps) {
    this.subscription = new TopicSubscription(deps.mqttClient, {
      listenBeforeSubscribe: false,
      unsubscribeErrors: 'rethrow-while-connected',
    });
  }

  /**
   * Subscribes to competition broadcast commands
   */
  async subscribeToCompetition(competitionId: string): Promise<void> {
    const closing = this.unsubscribeFromCompetition();
    const { isCurrent, assertStillJoined } = this.subscription.competitionGuard();
    await closing;
    if (!isCurrent()) return;

    await this.subscription.open(mqttTopicFilters.competitionCommands(competitionId), (msgTopic, payload) => {
      const parsed = parseMqttTopic(msgTopic);
      if (parsed?.kind !== 'competitionCommand') return;

      if (parsed.competitionId !== competitionId) return;
      void this.handleCommand(parsed, payload, assertStillJoined);
    });
  }

  /**
   * Unsubscribes from the competition
   */
  async unsubscribeFromCompetition(): Promise<void> {
    this.cancelPendingWaits();
    this.pendingShootOffs.clear();
    await this.subscription.close();
  }

  private cancelPendingWaits(shootOff?: PendingShootOff): void {
    for (const wait of this.pendingWaits) {
      if (shootOff && wait.shootOff !== shootOff) continue;
      clearTimeout(wait.timer);
      this.pendingWaits.delete(wait);
      wait.cancel(shootOff?.stopped ?? ErrorCatalog.createError('MQTT_NOT_IN_COMPETITION'));
    }
  }

  /**
   * Processes a command
   */
  private handleCommand(parsed: BroadcastTopic, payload: Buffer, assertStillJoined: () => void): Promise<void> {
    // Capture only earlier starts. An explicit retry received after STOP may use the same round.
    const earlierStarts = parsed.action === 'stop-shoot-off' ? [...this.pendingShootOffs] : [];
    let pending: PendingShootOff | undefined;
    const handling = this.deps.processor.handle({
      logContext: 'BroadcastCommandHandler',
      action: parsed.action,
      payload,
      commands: BROADCAST_COMMANDS,
      acknowledgementTopic: mqttTopics.competitionCommandAcknowledgement(
        parsed.competitionId,
        parsed.action,
        this.deps.laneIdentity.laneId(),
      ),
      competitionId: parsed.competitionId,
      prepare: (...command) => {
        const result = this.prepareCommand(command);
        if (!result.skip && command[0] === 'start-shoot-off') {
          const { runId, iteration } = command[1];
          pending = { competitionId: parsed.competitionId, runId, iteration };
          this.pendingShootOffs.add(pending);
        }
        return result;
      },
      continuesInterruption: ([action, command], interruption) =>
        action === 'advance-series'
          ? this.deps.progression.continuesInterruptedStage(parsed.competitionId, command, interruption)
          : Promise.resolve(false),
      execute: (...received) => {
        if (received[0] === 'stop-shoot-off') {
          assertStillJoined();
          const { runId, iteration } = received[1];
          for (const start of earlierStarts) {
            if (start.competitionId !== parsed.competitionId || start.runId !== runId || start.iteration !== iteration)
              continue;
            start.stopped = new Error('Shoot-off stopped before the scheduled start');
            this.cancelPendingWaits(start);
          }
        }
        return this.executeAction(received, parsed.competitionId, assertStillJoined, pending);
      },
    });
    return handling.finally(() => {
      if (pending) this.pendingShootOffs.delete(pending);
    });
  }

  private prepareCommand([action, command]: BroadcastCommand): CommandPreparation {
    const logger = getLogger();
    const { commandId } = command;
    const policy = BROADCAST_COMMANDS[action];
    // Targeted broadcast commands are ACKed only by their intended Lanes.
    if (policy.targeted) {
      const targetLaneIds = 'targetLaneIds' in command ? command.targetLaneIds : undefined;
      if (targetLaneIds && !targetLaneIds.includes(this.deps.laneIdentity.laneId())) {
        logger.info(
          `[BroadcastCommandHandler] Lane ${this.deps.laneIdentity.laneId()} not in targetLaneIds, skipping`,
          'mqtt',
        );
        return { skip: true };
      }
    }

    // Clock drift check (timer-related actions only)
    let warning: string | undefined;
    if (policy.timer) {
      const { issuedAt } = command;
      if (issuedAt) {
        const drift = Math.abs(Date.now() - new Date(issuedAt).getTime());
        if (drift > CLOCK_DRIFT_REJECT_THRESHOLD_MS) {
          const error = ErrorCatalog.createError('MQTT_CLOCK_OUT_OF_SYNC', { driftMs: drift });
          logger.error(`[BroadcastCommandHandler] Clock out of sync: driftMs=${drift}`, 'mqtt', { commandId, action });
          throw error;
        } else if (drift > CLOCK_DRIFT_WARNING_THRESHOLD_MS) {
          warning = 'clock_drift_detected';
          logger.warn(`[BroadcastCommandHandler] Clock drift detected: driftMs=${drift}`, 'mqtt', {
            commandId,
            action,
          });
        }
      }
    }

    return { warning };
  }

  /**
   * Executes an action
   */
  private async executeAction(
    [action, command, , assertAdmitted]: ReceivedBroadcastCommand,
    competitionId: string,
    assertMembership: () => void,
    pending?: PendingShootOff,
  ): Promise<void> {
    const { progression, shootOff, timedTarget } = this.deps;
    const assertStillJoined = () => {
      assertMembership();
      assertAdmitted();
      if (pending?.stopped) throw pending.stopped;
    };
    assertStillJoined();
    const waitUntil: WaitForDirectorStart = (startAt) => this.waitUntil(startAt, assertStillJoined, pending);
    switch (action) {
      case 'start-sighting':
        await progression.startSighting(competitionId, command, waitUntil);
        break;
      case 'end-sighting':
        await progression.endSighting(competitionId, assertStillJoined);
        break;
      case 'start-match':
        await progression.startMatch(competitionId, command, waitUntil);
        break;
      case 'advance-series':
        await progression.advanceSeries(competitionId, command, waitUntil, assertStillJoined);
        break;
      case 'finish-competition':
        await progression.finish(competitionId);
        assertStillJoined();
        await publishFinalSnapshots(this.deps, competitionId, command.commandId);
        break;
      case 'timer-started':
        await progression.timerStarted(competitionId, command, assertStillJoined);
        break;
      case 'timer-expired':
        await progression.timerExpired(competitionId, assertStillJoined);
        break;
      case 'start-shoot-off':
        await shootOff.start(competitionId, command, waitUntil, assertStillJoined);
        break;
      case 'stop-shoot-off':
        shootOff.stop(competitionId, command);
        break;
      case 'start-timed-target':
        await timedTarget.start(competitionId, command, assertStillJoined);
        break;
      case 'record-timed-target-unload':
        timedTarget.recordUnload(competitionId, command);
        break;
      case 'cancel-timed-target':
        timedTarget.cancel(competitionId, command);
        break;
      default: {
        const unhandled: never = action;
        throw new Error(`Unhandled competition command ${String(unhandled)}`);
      }
    }
  }

  /**
   * Waits for a Director start time; rejects if the Lane leaves the competition or disconnects first. The returned
   * check rejects the same way later, for callers that yield again before they change the competition.
   */
  private async waitUntil(
    absoluteTime: string,
    assertStillJoined: () => void,
    shootOff?: PendingShootOff,
  ): Promise<() => void> {
    assertStillJoined();
    const deadlineMs = new Date(absoluteTime).getTime();
    let delayMs = timeoutDelay(deadlineMs, Date.now());
    while (delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const wait = {
          timer: setTimeout(() => {
            this.pendingWaits.delete(wait);
            resolve();
          }, delayMs),
          shootOff,
          cancel: reject,
        };
        this.pendingWaits.add(wait);
      });
      assertStillJoined();
      delayMs = timeoutDelay(deadlineMs, Date.now());
    }
    return assertStillJoined;
  }
}
