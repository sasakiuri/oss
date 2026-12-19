// SPDX-License-Identifier: MIT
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
  private readonly pendingWaits = new Set<{ timer: ReturnType<typeof setTimeout>; cancel: () => void }>();
  /** Changes whenever the competition subscription is closed or replaced. */
  private subscriptionGeneration = 0;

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
    await this.unsubscribeFromCompetition();

    await this.subscription.open(mqttTopicFilters.competitionCommands(competitionId), (msgTopic, payload) => {
      const parsed = parseMqttTopic(msgTopic);
      if (parsed?.kind !== 'competitionCommand') return;

      void this.handleCommand(parsed, payload);
    });
  }

  /**
   * Unsubscribes from the competition
   */
  async unsubscribeFromCompetition(): Promise<void> {
    this.cancelPendingWaits();
    await this.subscription.close();
  }

  private cancelPendingWaits(): void {
    this.subscriptionGeneration += 1;
    for (const wait of this.pendingWaits) {
      clearTimeout(wait.timer);
      wait.cancel();
    }
    this.pendingWaits.clear();
  }

  /**
   * Processes a command
   */
  private handleCommand(parsed: BroadcastTopic, payload: Buffer): Promise<void> {
    // Sending the executing acknowledgement yields before the start handler runs.
    const generation = this.subscriptionGeneration;
    const assertStillJoined = () => {
      if (generation !== this.subscriptionGeneration) throw ErrorCatalog.createError('MQTT_NOT_IN_COMPETITION');
    };
    return this.deps.processor.handle({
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
      prepare: (...command) => this.prepareCommand(command),
      continuesInterruption: ([action, command], interruption) =>
        action === 'advance-series'
          ? this.deps.progression.continuesInterruptedStage(parsed.competitionId, command, interruption)
          : Promise.resolve(false),
      execute: (...received) => this.executeAction(received, parsed.competitionId, assertStillJoined),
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
    [action, command]: ReceivedBroadcastCommand,
    competitionId: string,
    assertStillJoined: () => void,
  ): Promise<void> {
    const { progression, shootOff, timedTarget } = this.deps;
    if ('timerStartAt' in command) assertStillJoined();
    const waitUntil: WaitForDirectorStart = (startAt) => this.waitUntil(startAt, assertStillJoined);
    switch (action) {
      case 'start-sighting':
        await progression.startSighting(competitionId, command, waitUntil);
        break;
      case 'end-sighting':
        await progression.endSighting(competitionId);
        break;
      case 'start-match':
        await progression.startMatch(competitionId, command, waitUntil);
        break;
      case 'advance-series':
        await progression.advanceSeries(competitionId, command, waitUntil);
        break;
      case 'finish-competition':
        await progression.finish(competitionId);
        await publishFinalSnapshots(this.deps, competitionId, command.commandId);
        break;
      case 'timer-started':
        await progression.timerStarted(competitionId, command);
        break;
      case 'timer-expired':
        await progression.timerExpired(competitionId);
        break;
      case 'start-shoot-off':
        await shootOff.start(competitionId, command, waitUntil);
        break;
      case 'stop-shoot-off':
        shootOff.stop(competitionId, command);
        break;
      case 'start-timed-target':
        await timedTarget.start(competitionId, command);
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
  private async waitUntil(absoluteTime: string, assertStillJoined: () => void): Promise<() => void> {
    assertStillJoined();
    const delayMs = new Date(absoluteTime).getTime() - Date.now();
    if (delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const wait = {
          timer: setTimeout(() => {
            this.pendingWaits.delete(wait);
            resolve();
          }, delayMs),
          cancel: () => reject(ErrorCatalog.createError('MQTT_NOT_IN_COMPETITION')),
        };
        this.pendingWaits.add(wait);
      });
      assertStillJoined();
    }
    return assertStillJoined;
  }
}
