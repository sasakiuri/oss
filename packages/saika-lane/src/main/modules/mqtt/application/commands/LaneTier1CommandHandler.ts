// SPDX-License-Identifier: Apache-2.0
/** Handles competition membership and starts competition subscriptions after joining. */

import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import type { ClockProbeAcknowledgementData } from '@sasakiuri/saika-protocol/Acknowledgement';
import { commandSchemasForScope, type MqttCommandActionOf } from '@sasakiuri/saika-protocol/commands';
import { mqttTopicFilters, mqttTopics, parseMqttTopic, type ParsedMqttTopicOf } from '@sasakiuri/saika-protocol/topics';

import type { ICompetitionShootOffControl } from '@/main/modules/competition-shoot-off';
import type { DirectorMembership, LaneAssignments } from '@/main/modules/lane-assignment';
import type { CompetitionCueSubscriber } from '@/main/modules/mqtt/application/CompetitionCueSubscriber';
import type { CompetitionStateSubscriber } from '@/main/modules/mqtt/application/CompetitionStateSubscriber';
import type { LaneSafetyStatePublisher } from '@/main/modules/mqtt/application/LaneSafetyStatePublisher';
import type { RetainPublisher } from '@/main/modules/mqtt/application/RetainPublisher';
import type { RpcRequestHandler } from '@/main/modules/mqtt/application/RpcRequestHandler';
import { TopicSubscription } from '@/main/modules/mqtt/application/TopicSubscription';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import { laneCommandSchemas } from '@/main/modules/mqtt/domain/MqttCommandSchemas';
import {
  toLaneSafetyStateDto,
  type ILaneSafetyStopControl,
  type LaneSafetyStopState,
} from '@/main/modules/safety-stop';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import { cancelActiveTimedTarget, type ITimedTargetControl } from '@/main/modules/timed-target';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

import type { BroadcastCommandHandler } from './BroadcastCommandHandler';
import {
  laneCommandTable,
  type LaneCommandPolicy,
  type LaneCommandProcessor,
  type ReceivedLaneCommandArgs,
} from './LaneCommandProcessor';
import type { PerLaneCommandHandler } from './PerLaneCommandHandler';

interface Tier1CommandPolicy extends LaneCommandPolicy {
  /** Membership and safety commands handle the Lane latches themselves. */
  readonly whileSafetyStopped: 'run';
  /** Lane-scope commands name no competition. */
  readonly whileInterrupted: 'run';
  readonly whileTransferPending: 'run';
}

const UNGATED = { whileSafetyStopped: 'run', whileInterrupted: 'run', whileTransferPending: 'run' } as const;

const TIER1_POLICIES = {
  'join-competition': { requiresReady: true, ...UNGATED },
  'leave-competition': { requiresReady: false, ...UNGATED },
  'probe-clock': { requiresReady: false, ...UNGATED },
  /** A STOP whose request could not be recorded may be delivered again with the same command ID. */
  'activate-safety-stop': {
    requiresReady: false,
    ...UNGATED,
    executeWhileAcknowledging: true,
    retryAfterErrorCodes: ['STOP_REQUEST_UNRECORDED'],
  },
  'clear-safety-stop': { requiresReady: false, ...UNGATED },
} as const satisfies Record<MqttCommandActionOf<'lane'>, Tier1CommandPolicy>;

export const TIER1_COMMANDS = laneCommandTable(commandSchemasForScope(laneCommandSchemas, 'lane'), TIER1_POLICIES);

type Tier1Topic = ParsedMqttTopicOf<'laneCommand'>;

export interface LaneTier1CommandHandlerDeps {
  mqttClient: IMqttClientService;
  processor: LaneCommandProcessor;
  broadcastHandler: Pick<BroadcastCommandHandler, 'subscribeToCompetition' | 'unsubscribeFromCompetition'>;
  perLaneHandler: Pick<PerLaneCommandHandler, 'subscribeToCompetition' | 'unsubscribeFromCompetition'>;
  rpcHandler: Pick<RpcRequestHandler, 'subscribe' | 'unsubscribe'>;
  competitionStateSubscriber: Pick<CompetitionStateSubscriber, 'subscribe' | 'unsubscribe'>;
  competitionCueSubscriber: Pick<CompetitionCueSubscriber, 'subscribe' | 'unsubscribe'>;
  retainPublisher: Pick<RetainPublisher, 'clearCompetitionTopics'>;
  laneAssignments: Pick<LaneAssignments, 'clearStored'>;
  membership: DirectorMembership;
  laneIdentity: Pick<LaneIdentity, 'laneId'>;
  safetyStopControl: ILaneSafetyStopControl;
  safetyStatePublisher: Pick<LaneSafetyStatePublisher, 'publishCurrentState'>;
  competitionShootOffControl: ICompetitionShootOffControl;
  timedTargetControl: ITimedTargetControl;
}

export class LaneTier1CommandHandler {
  private readonly subscription: TopicSubscription;
  private readonly membershipChanges = new SerialQueue();
  // A failed leave keeps the saved membership but has already detached the listeners.
  private subscribedCompetitionId: string | null = null;

  constructor(private readonly deps: LaneTier1CommandHandlerDeps) {
    this.subscription = new TopicSubscription(deps.mqttClient, {
      listenBeforeSubscribe: true,
      unsubscribeErrors: 'ignore',
    });
  }

  /**
   * Subscribes to Tier1 commands
   */
  subscribe(): Promise<void> {
    return this.membershipChanges.run(() => this.subscribeNow());
  }

  private async subscribeNow(): Promise<void> {
    await this.unsubscribeTier1Topic();

    await this.subscription.open(
      mqttTopicFilters.laneCommands(this.deps.laneIdentity.laneId()),
      (msgTopic, payload) => {
        const parsed = parseMqttTopic(msgTopic);
        if (parsed?.kind !== 'laneCommand') return;
        if (parsed.laneId !== this.deps.laneIdentity.laneId()) return;

        if (parsed.action === 'join-competition' || parsed.action === 'leave-competition') {
          // Order membership changes by receipt, including commands received while restoring a saved membership.
          const { isCurrent } = this.subscription.competitionGuard();
          const scope = this.deps.mqttClient.connectionScope;
          void this.membershipChanges.run(async () => {
            if (
              !isCurrent() ||
              scope !== this.deps.mqttClient.connectionScope ||
              parsed.laneId !== this.deps.laneIdentity.laneId()
            )
              return;
            await this.handleCommand(parsed, payload);
          });
        } else {
          // A pending membership transition must never delay a STOP or a clock probe.
          void this.handleCommand(parsed, payload);
        }
      },
    );

    const savedCompetitionId = this.competitionId;
    if (savedCompetitionId) {
      try {
        await this.activateCompetitionSubscriptions(savedCompetitionId, 'restore');
      } catch (error) {
        await this.deactivateCompetitionSubscriptions();
        this.deps.membership.setCompetitionId(null);
        getLogger().warn('[LaneTier1CommandHandler] Failed to restore competition membership', 'mqtt', {
          competitionId: savedCompetitionId,
          error: errorMessage(error),
        });
      }
    }
  }

  /**
   * Unsubscribes
   */
  unsubscribe(): Promise<void> {
    return this.membershipChanges.run(async () => {
      if (this.competitionId) {
        await this.deactivateCompetitionSubscriptions();
      }
      await this.unsubscribeTier1Topic();
    });
  }

  private async unsubscribeTier1Topic(): Promise<void> {
    await this.subscription.close();
  }

  /**
   * Returns the competition ID currently joined
   */
  get competitionId(): string | null {
    return this.deps.membership.snapshot.competitionId;
  }

  /**
   * Processes a command
   */
  private handleCommand(parsed: Tier1Topic, payload: Buffer): Promise<void> {
    return this.deps.processor.handle({
      logContext: 'LaneTier1CommandHandler',
      action: parsed.action,
      payload,
      commands: TIER1_COMMANDS,
      acknowledgementTopic: mqttTopics.laneCommandAcknowledgement(this.deps.laneIdentity.laneId(), parsed.action),
      execute: (...received) => this.executeAction(received),
    });
  }

  /**
   * Executes an action
   */
  private async executeAction([action, command, laneReceivedAt]: ReceivedLaneCommandArgs<
    typeof TIER1_COMMANDS
  >): Promise<Record<string, unknown> | undefined> {
    switch (action) {
      case 'join-competition': {
        const competitionId = command.competitionId;
        const joined = this.competitionId;

        if (joined === competitionId && this.subscribedCompetitionId === competitionId) {
          getLogger().info(`[LaneTier1CommandHandler] Already joined competition: ${competitionId}`, 'mqtt');
          return undefined;
        }
        if (joined && joined !== competitionId) {
          throw ErrorCatalog.createError('MQTT_ALREADY_IN_COMPETITION', {
            competitionId: joined,
          });
        }

        try {
          await this.activateCompetitionSubscriptions(competitionId, joined ? 'restore' : 'join');
          this.deps.membership.setCompetitionId(competitionId);
        } catch (error) {
          await this.deactivateCompetitionSubscriptions();
          throw error;
        }

        getLogger().info(`[LaneTier1CommandHandler] Joined competition: ${competitionId}`, 'mqtt');
        return undefined;
      }

      case 'leave-competition': {
        const competitionId = command.competitionId;

        if (!this.competitionId) {
          throw ErrorCatalog.createError('MQTT_NOT_IN_COMPETITION');
        }
        if (this.competitionId !== competitionId) {
          throw ErrorCatalog.createError('MQTT_COMPETITION_STATE_MISMATCH', {
            detail: `joined=${this.competitionId}, requested=${competitionId}`,
          });
        }

        cancelActiveTimedTarget(this.deps.timedTargetControl, 'Lane left the competition', competitionId);
        const shootOff = this.deps.competitionShootOffControl.getState();
        if (shootOff?.competitionId === competitionId) {
          this.deps.competitionShootOffControl.close(competitionId, shootOff.runId, shootOff.iteration);
        }
        // Cancel scheduled starts before a broker round trip can let a shoot-off reopen. Tier 1 stays active.
        const cleanup = this.deactivateCompetitionSubscriptions();
        try {
          await this.deps.retainPublisher.clearCompetitionTopics(competitionId, this.deps.laneIdentity.laneId());
        } catch (error) {
          // An outstanding UNSUBSCRIBE must not remove the next join's subscriptions.
          await cleanup;
          throw error;
        }
        for (const result of await cleanup) {
          if (result.status === 'rejected') throw result.reason;
        }

        // A failed leave keeps both membership and the assignment needed on reconnect.
        this.deps.laneAssignments.clearStored(competitionId);
        this.deps.membership.setCompetitionId(null);

        getLogger().info(`[LaneTier1CommandHandler] Left competition: ${competitionId}`, 'mqtt');
        return undefined;
      }

      case 'probe-clock': {
        return {
          directorSentAt: command.directorSentAt,
          laneReceivedAt: laneReceivedAt.toISOString(),
          laneSentAt: new Date().toISOString(),
        } satisfies ClockProbeAcknowledgementData;
      }

      case 'activate-safety-stop': {
        let state: LaneSafetyStopState;
        try {
          state = await this.deps.safetyStopControl.activate({
            safetyStopId: command.safetyStopId,
            reason: command.reason,
            issuedBy: command.issuedBy,
            issuedAt: new Date(command.issuedAt),
          });
        } catch (error) {
          // Either a storage or a timer failure can leave a latch in force. Preserve the
          // original failure code so an unrecorded STOP can still be redelivered.
          try {
            const stop = this.deps.safetyStopControl.unrecordedStop ?? this.deps.safetyStopControl.getState();
            if (stop?.status === 'STOPPED') this.closeFiringWindows(stop);
          } catch (cleanupError) {
            logSafetyStopCancellationFailure(cleanupError);
          }
          throw error;
        }
        try {
          this.closeFiringWindows(state);
        } finally {
          // Publish the latched STOP even when a window could not be closed.
          await this.deps.safetyStatePublisher.publishCurrentState();
        }
        return toSafetyCommandData(state);
      }

      case 'clear-safety-stop': {
        const state = await this.deps.safetyStopControl.clear(
          {
            safetyStopId: command.safetyStopId,
            clearanceReason: command.clearanceReason,
            confirmedSafe: command.confirmedSafe,
            clearedBy: command.issuedBy,
            clearedAt: new Date(command.issuedAt),
          },
          (stop) => this.closeFiringWindows(stop),
        );
        await this.deps.safetyStatePublisher.publishCurrentState();
        return toSafetyCommandData(state);
      }
    }
  }

  /** Attempt both closures even when one store is unavailable. Clearance retries any remaining work. */
  private closeFiringWindows(stop: LaneSafetyStopState): void {
    const failures: unknown[] = [];
    try {
      cancelActiveTimedTarget(this.deps.timedTargetControl, `Safety stop ${stop.safetyStopId}: ${stop.reason}`);
    } catch (error) {
      failures.push(error);
    }
    try {
      const shootOff = this.deps.competitionShootOffControl.getState();
      if (shootOff) {
        this.deps.competitionShootOffControl.close(shootOff.competitionId, shootOff.runId, shootOff.iteration);
      }
    } catch (error) {
      failures.push(error);
    }
    if (failures.length > 1) throw new AggregateError(failures, 'Failed to close both firing windows during STOP');
    if (failures.length) throw failures[0];
  }

  private async activateCompetitionSubscriptions(competitionId: string, mode: 'join' | 'restore'): Promise<void> {
    // The state subscriber is first so the retained Director state can create
    // the matching local competition before any broadcast command is accepted.
    await this.deps.competitionStateSubscriber.subscribe(competitionId, mode);
    await this.deps.competitionCueSubscriber.subscribe(competitionId);
    await this.deps.broadcastHandler.subscribeToCompetition(competitionId);
    await this.deps.perLaneHandler.subscribeToCompetition(competitionId);
    await this.deps.rpcHandler.subscribe(competitionId);
    this.subscribedCompetitionId = competitionId;
  }

  private deactivateCompetitionSubscriptions() {
    this.subscribedCompetitionId = null;
    return Promise.allSettled([
      this.deps.broadcastHandler.unsubscribeFromCompetition(),
      this.deps.perLaneHandler.unsubscribeFromCompetition(),
      this.deps.rpcHandler.unsubscribe(),
      this.deps.competitionStateSubscriber.unsubscribe(),
      this.deps.competitionCueSubscriber.unsubscribe(),
    ]);
  }
}

function logSafetyStopCancellationFailure(error: unknown): void {
  getLogger().error('[LaneTier1CommandHandler] Failed to close firing windows during a safety stop', 'mqtt', {
    error: errorMessage(error),
  });
}

function toSafetyCommandData(state: LaneSafetyStopState): Record<string, unknown> {
  const { safetyStopId, status, timerSnapshot } = toLaneSafetyStateDto(state);
  return { safetyStopId, status, ...timerSnapshot, timerRestarted: false };
}
