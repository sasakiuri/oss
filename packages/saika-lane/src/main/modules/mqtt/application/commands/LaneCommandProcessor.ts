// SPDX-License-Identifier: Apache-2.0
import type { CommandAcknowledgement } from '@sasakiuri/saika-protocol/Acknowledgement';
import { z } from 'zod';

import type { ICompetitionInterruptionControl, LaneInterruptionRecord } from '@/main/modules/competition-interruption';
import { decodeMqttPayload } from '@/main/modules/mqtt/application/decodeMqttPayload';
import type { ICommandAuthorizationPolicy } from '@/main/modules/mqtt/domain/CommandAuthorizationPolicy';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { IReserveLaneTransferControl } from '@/main/modules/reserve-lane-transfer/domain/ReserveLaneTransfer';
import { assertSafetyStopCleared, type ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import { codedError } from '@/main/shared-infra/errors/codedError';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

import type { CommandIdempotencyGuard } from './CommandIdempotencyGuard';

/** Reads the JSON of an unknown action, which is refused only after the payload is known to be JSON. */
const ANY_JSON = z.unknown();

interface CommandEnvelope {
  commandId: string;
  issuedBy: string;
  issuerId?: string;
}

/** What an active latch does to an action before it runs: reject it, run it, or acknowledge it without effect. */
type ActiveLatchPolicy = 'block' | 'run' | 'ignore';

/**
 * How the receive boundary gates one action after sending its `executing` acknowledgement. `run` leaves any check of that
 * state to the action itself.
 */
export interface LaneCommandPolicy {
  /** The action is rejected until Lane startup is READY. */
  readonly requiresReady: boolean;
  readonly whileSafetyStopped: ActiveLatchPolicy;
  /** Read for the competition the command topic names; Lane-scope actions must `run`. */
  readonly whileInterrupted: ActiveLatchPolicy;
  /**
   * Blocks the action while a reserve transfer is pending. Competition and session commands it sends through the
   * command bus are also held there, whatever this says.
   */
  readonly whileTransferPending: 'block' | 'run';
  /** Apply a stop immediately, even while the broker has yet to confirm receipt. */
  readonly executeWhileAcknowledging?: true;
  /** Failure codes after which the same command ID runs again instead of being skipped as a duplicate. */
  readonly retryAfterErrorCodes?: readonly string[];
}

/** Receive-side facts every handler declares for each action it accepts. */
export interface LaneCommandDescriptor extends LaneCommandPolicy {
  readonly schema: z.ZodType<CommandEnvelope>;
}

export type LaneCommandTable = Readonly<Record<string, LaneCommandDescriptor>>;

/** One validated command as `[action, command]`, with the payload type of that action. */
export type LaneCommandArgs<Table extends LaneCommandTable> = {
  [Action in keyof Table & string]: [action: Action, command: z.output<Table[Action]['schema']>];
}[keyof Table & string];

/** The receipt time and an admission check to repeat after asynchronous work accompany the typed command. */
export type ReceivedLaneCommandArgs<Table extends LaneCommandTable> = {
  [Action in keyof Table & string]: [
    action: Action,
    command: z.output<Table[Action]['schema']>,
    receivedAt: Date,
    assertAdmitted: () => void,
  ];
}[keyof Table & string];

/** Joins the protocol payload schema of each action with the handler's policy for that action. */
export function laneCommandTable<
  Schemas extends Readonly<Record<string, z.ZodType<CommandEnvelope>>>,
  Policies extends { readonly [Action in keyof Schemas]: LaneCommandPolicy },
>(schemas: Schemas, policies: Policies): LaneCommandTableOf<Schemas, Policies> {
  const entries = Object.entries(schemas).map(([action, schema]) => [action, { ...policies[action], schema }]);
  return Object.fromEntries(entries) as LaneCommandTableOf<Schemas, Policies>;
}

type LaneCommandTableOf<Schemas, Policies extends { readonly [Action in keyof Schemas]: unknown }> = {
  readonly [Action in keyof Schemas]: Policies[Action] & { readonly schema: Schemas[Action] };
};

export interface CommandPreparation {
  skip?: boolean;
  warning?: string;
}

interface CommandRequest<Table extends LaneCommandTable> {
  /** Log prefix naming the handler that received the command. */
  logContext: string;
  action: string;
  payload: Buffer;
  acknowledgementTopic: string;
  commands: Table;
  /** The competition the command topic names, whose interruption the policy reads. */
  competitionId?: string;
  prepare?: (...command: LaneCommandArgs<Table>) => CommandPreparation;
  /** Lets an action that the interruption blocks continue the interrupted stage instead. */
  continuesInterruption?: (command: LaneCommandArgs<Table>, interruption: LaneInterruptionRecord) => Promise<boolean>;
  execute: (...command: ReceivedLaneCommandArgs<Table>) => Promise<Record<string, unknown> | void>;
}

/** The Lane states the command policies refer to. */
interface LaneCommandLatches {
  safetyStop: Pick<ILaneSafetyStopControl, 'isStopped' | 'getState'>;
  interruptions: Pick<ICompetitionInterruptionControl, 'get'>;
  reserveTransfer: Pick<IReserveLaneTransferControl, 'assertMutationAllowed'>;
}

export interface LaneCommandProcessorDeps {
  mqttClient: Pick<IMqttClientService, 'publish' | 'connectionScope'>;
  idempotencyGuard: Pick<CommandIdempotencyGuard, 'check' | 'forget'>;
  commandAuthorization: ICommandAuthorizationPolicy;
  laneIdentity: Pick<LaneIdentity, 'laneId'>;
  isReady: () => boolean;
  latches: LaneCommandLatches;
}

/** Shared receive boundary for validation, authorization, deduplication and two-phase acknowledgements. */
export class LaneCommandProcessor {
  constructor(private readonly deps: LaneCommandProcessorDeps) {}

  async handle<Table extends LaneCommandTable>(request: CommandRequest<Table>): Promise<void> {
    const receivedAt = new Date();
    const { logContext, action, payload, acknowledgementTopic: topic } = request;
    const logger = getLogger();
    // Incoming actions must be own registry entries, never Object prototype members.
    const descriptor: LaneCommandDescriptor | undefined = Object.hasOwn(request.commands, action)
      ? request.commands[action]
      : undefined;
    const decoded = decodeMqttPayload(payload, descriptor?.schema ?? ANY_JSON);
    if (decoded.status === 'invalid-json') {
      logger.error(`[${logContext}] Failed to parse JSON`, 'mqtt', { action });
      return;
    }
    if (!descriptor) {
      const error = ErrorCatalog.createError('MQTT_UNKNOWN_COMMAND_ACTION', { action });
      await this.publishAck(logContext, topic, { commandId: '', status: 'error', error });
      return;
    }
    if (decoded.status === 'invalid-payload') {
      const error = ErrorCatalog.createError('MQTT_COMMAND_VALIDATION_FAILED', {
        action,
        detail: decoded.error.message,
      });
      const commandId = stringProperty(decoded.raw, 'commandId') ?? '';
      await this.publishAck(logContext, topic, { commandId, status: 'error', error });
      return;
    }

    const command = decoded.data as CommandEnvelope;
    const { commandId } = command;
    const authorization = this.deps.commandAuthorization.assess({
      issuedBy: command.issuedBy,
      ...(command.issuerId !== undefined ? { issuerId: command.issuerId } : {}),
    });
    if (!authorization.allowed) {
      const error = ErrorCatalog.createError('MQTT_COMMAND_UNAUTHORIZED', { detail: authorization.reason });
      await this.publishAck(logContext, topic, { commandId, status: 'error', error });
      return;
    }
    // The payload was parsed with this action's schema, so the pair matches one member of the typed union.
    const received = [action, command] as LaneCommandArgs<Table>;
    const scope = this.deps.mqttClient.connectionScope;
    const laneId = this.deps.laneIdentity.laneId();
    const isCurrent = () =>
      scope === this.deps.mqttClient.connectionScope && laneId === this.deps.laneIdentity.laneId();
    try {
      const preparation = request.prepare?.(...received);
      if (preparation?.skip) return;
      this.assertReady(descriptor);
      if (this.deps.idempotencyGuard.check(commandId)) {
        logger.info(`[${logContext}] Duplicate command skipped: ${commandId}`, 'mqtt');
        return;
      }
      const warning = [authorization.warning, preparation?.warning].filter(Boolean).join('; ') || undefined;
      const checkStop = descriptor.whileSafetyStopped === 'block' ? this.stopGuard(action) : undefined;
      const executing = this.publishAck(logContext, topic, { commandId, status: 'executing' });
      if (!descriptor.executeWhileAcknowledging) {
        await executing;
        if (!isCurrent()) return;
      }
      let data: Record<string, unknown> | void = undefined;
      try {
        const checkInterruption = await this.admit(descriptor, request, received);
        if (checkInterruption) {
          const assertAdmitted = () => {
            // A received STOP must still take effect. Never forward its result to a replacement client.
            if (!descriptor.executeWhileAcknowledging && !isCurrent()) throw new Error('MQTT command source changed');
            checkStop?.();
            checkInterruption();
          };
          assertAdmitted();
          data = await request.execute(
            ...([...received, receivedAt, assertAdmitted] as ReceivedLaneCommandArgs<Table>),
          );
        }
      } finally {
        // Keep the final acknowledgement behind the first one on both success and failure.
        if (descriptor.executeWhileAcknowledging) await executing;
      }
      if (!isCurrent()) return;
      await this.publishAck(logContext, topic, {
        commandId,
        status: 'done',
        ...(data ? { data } : {}),
        ...(warning ? { warning } : {}),
      });
    } catch (error) {
      const message = errorMessage(error);
      const code = stringProperty(error, 'code') ?? 'MQTT_COMMAND_EXECUTION_FAILED';
      if (descriptor.retryAfterErrorCodes?.includes(code)) this.deps.idempotencyGuard.forget(commandId);
      logger.error(`[${logContext}] Command failed: ${action}`, 'mqtt', { error: message, commandId });
      if (!isCurrent()) return;
      await this.publishAck(logContext, topic, { commandId, status: 'error', error: { code, message } });
    }
  }

  private assertReady(policy: LaneCommandPolicy): void {
    if (policy.requiresReady && !this.deps.isReady())
      throw new Error('Lane startup is not READY. Recover the saved run before issuing competition commands.');
  }

  /** Clearance permits a fresh command. It cannot reinstate one received before or during the STOP. */
  private stopGuard(action: string): () => void {
    const { safetyStop } = this.deps.latches;
    const stopped = safetyStop.isStopped();
    const previous = safetyStop.getState();
    return () => {
      assertSafetyStopCleared(safetyStop, action);
      const current = safetyStop.getState();
      if (
        stopped ||
        current?.safetyStopId !== previous?.safetyStopId ||
        current?.clearedAt?.getTime() !== previous?.clearedAt?.getTime()
      ) {
        throw codedError(
          'LANE_TIMER_RUN_BLOCKED',
          `Safety stop invalidated ${action}. Issue a new command after clearance.`,
        );
      }
    };
  }

  /** Recheck the synchronous gates after an action awaits its own authorization or competition lookup. */
  assertNotBlocked(action: string, policy: LaneCommandPolicy): void {
    this.assertReady(policy);
    const { safetyStop, reserveTransfer } = this.deps.latches;
    if (policy.whileTransferPending === 'block') reserveTransfer.assertMutationAllowed();
    if (policy.whileSafetyStopped === 'block') assertSafetyStopCleared(safetyStop, action);
  }

  /**
   * Applies the action's policy to the active latches: null acknowledges the command without effect, and a blocked
   * action throws. An ignored safety stop wins; then the transfer, the safety stop and the interruption are checked.
   */
  private async admit<Table extends LaneCommandTable>(
    policy: LaneCommandPolicy,
    request: CommandRequest<Table>,
    command: LaneCommandArgs<Table>,
  ): Promise<(() => void) | null> {
    const { safetyStop, interruptions } = this.deps.latches;
    const [action] = command;
    if (policy.whileSafetyStopped === 'ignore' && safetyStop.isStopped()) return null;
    this.assertNotBlocked(action, policy);
    if (policy.whileInterrupted === 'run') return () => undefined;
    const { competitionId } = request;
    if (competitionId === undefined) throw new Error(`${action} names no competition to check interruption`);
    const interruption = interruptions.get(competitionId);
    if (policy.whileInterrupted === 'ignore') return interruption ? null : () => undefined;
    const interruptionId = interruption?.interruptionId;
    const status = interruption?.status;
    if (interruption && !(await request.continuesInterruption?.(command, interruption))) {
      throw codedError(
        'MQTT_LANE_INTERRUPTED',
        `Cannot apply ${action} while Lane interruption ${interruptionId} is active`,
      );
    }
    // An exception for continuing an interrupted stage only covers that interruption and phase.
    return () => {
      const current = interruptions.get(competitionId);
      if (current?.interruptionId !== interruptionId || current?.status !== status)
        throw codedError('MQTT_LANE_INTERRUPTED', `Lane interruption changed while applying ${action}`);
    };
  }

  private async publishAck(
    logContext: string,
    topic: string,
    result: Omit<CommandAcknowledgement, 'laneId' | 'acknowledgedAt'>,
  ): Promise<void> {
    const ack: CommandAcknowledgement = {
      ...result,
      // DomainError contains internal metadata; only the wire error fields belong in an ACK.
      ...(result.error ? { error: { code: result.error.code, message: result.error.message } } : {}),
      laneId: this.deps.laneIdentity.laneId(),
      acknowledgedAt: new Date().toISOString(),
    };
    try {
      await this.deps.mqttClient.publish(topic, JSON.stringify(ack), { qos: 1, retain: false });
    } catch (error) {
      getLogger().error(`[${logContext}] Failed to publish ACK`, 'mqtt', {
        error: errorMessage(error),
      });
    }
  }
}

function stringProperty(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null || !(key in value)) return undefined;
  const property = (value as Record<string, unknown>)[key];
  return typeof property === 'string' ? property : undefined;
}
