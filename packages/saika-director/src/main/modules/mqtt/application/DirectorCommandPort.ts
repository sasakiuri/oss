// SPDX-License-Identifier: Apache-2.0
import {
  MQTT_COMMAND_ACTIONS,
  MQTT_COMMAND_SCHEMAS,
  type MqttCommandAction,
  type MqttCommandActionOf,
} from '@sasakiuri/saika-protocol/commands';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';
import type { z } from 'zod';

import type { CommandExecutionResult } from './DirectorMqttTypes';
import type { PublishCommandOptions } from './MqttCommandDispatcher';

type CommandSchema<Action extends MqttCommandAction> =
  (typeof MQTT_COMMAND_SCHEMAS)[(typeof MQTT_COMMAND_ACTIONS)[Action]['schema']];

/** The payload Lane receives for an action. */
export type MqttCommand<Action extends MqttCommandAction> = z.output<CommandSchema<Action>>;

export interface ValidatedCommand<Action extends MqttCommandAction> {
  readonly action: Action;
  readonly payload: MqttCommand<Action>;
}

type CommandIdentity = 'commandId' | 'issuedBy' | 'issuerId' | 'issuedAt';

/** The action's own payload fields; the port adds the command identity. `issuedBy` may name the official. */
export type CommandFields<Action extends MqttCommandAction> = Omit<z.input<CommandSchema<Action>>, CommandIdentity> & {
  readonly issuedBy?: string;
};

/**
 * Command identity and connected publication, shared by focused control workflows. Each publish
 * method addresses one topic scope, so an action can only be sent on the topic its scope defines, and
 * only with the payload of that action.
 */
export interface DirectorCommandPort {
  /**
   * Adds a new command identity to the fields and validates the payload with the action's schema. The
   * payload is sent as built, so the fields come in schema order and already normalized (trimmed texts):
   * the bytes Lane receives are exactly what the schema accepts.
   */
  command<Action extends MqttCommandAction>(action: Action, fields: CommandFields<Action>): ValidatedCommand<Action>;
  /** Sends a Lane command and waits for that Lane's acknowledgement. */
  publishLaneCommand<Action extends MqttCommandActionOf<'lane'>>(
    laneId: string,
    command: ValidatedCommand<Action>,
    onPublished?: () => void,
  ): Promise<CommandExecutionResult<Action>>;
  /** Sends a command to one competition Lane and waits for that Lane's acknowledgement. */
  publishCompetitionLaneCommand<Action extends MqttCommandActionOf<'competition-lane'>>(
    competitionId: string,
    laneId: string,
    command: ValidatedCommand<Action>,
    onPublished?: () => void,
  ): Promise<CommandExecutionResult<Action>>;
  /** Broadcasts a competition command and waits for an acknowledgement from each expected Lane. */
  publishCompetitionCommand<Action extends MqttCommandActionOf<'competition'>>(
    competitionId: string,
    command: ValidatedCommand<Action>,
    expectedLaneIds: readonly string[],
    onPublished?: () => void,
  ): Promise<CommandExecutionResult<Action>>;
}

export function createDirectorCommandPort(
  directorId: string,
  publishCommand: (options: PublishCommandOptions) => Promise<CommandExecutionResult>,
): DirectorCommandPort {
  /** The publisher answers with the result of the action it published. */
  const publish = <Action extends MqttCommandAction>(options: PublishCommandOptions & { action: Action }) =>
    publishCommand(options) as Promise<CommandExecutionResult<Action>>;
  const commandBase = (fields: Record<string, unknown>) => ({
    commandId: crypto.randomUUID(),
    issuedBy: directorId,
    issuerId: directorId,
    issuedAt: new Date().toISOString(),
    ...fields,
  });
  return {
    command: <Action extends MqttCommandAction>(action: Action, fields: CommandFields<Action>) => {
      const payload = commandBase(fields);
      MQTT_COMMAND_SCHEMAS[MQTT_COMMAND_ACTIONS[action].schema].parse(payload);
      return { action, payload: payload as MqttCommand<Action> };
    },
    publishLaneCommand: (laneId, { action, payload }, onPublished) =>
      publish({
        action,
        topic: mqttTopics.laneCommand(laneId, action),
        acknowledgementTopic: () => mqttTopics.laneCommandAcknowledgement(laneId, action),
        payload,
        expectedLaneIds: [laneId],
        onPublished,
      }),
    publishCompetitionLaneCommand: (competitionId, laneId, { action, payload }, onPublished) =>
      publish({
        action,
        topic: mqttTopics.laneCompetitionCommand(competitionId, laneId, action),
        acknowledgementTopic: () => mqttTopics.laneCompetitionCommandAcknowledgement(competitionId, laneId, action),
        payload,
        expectedLaneIds: [laneId],
        onPublished,
      }),
    publishCompetitionCommand: (competitionId, { action, payload }, expectedLaneIds, onPublished) =>
      publish({
        action,
        topic: mqttTopics.competitionCommand(competitionId, action),
        acknowledgementTopic: (laneId) => mqttTopics.competitionCommandAcknowledgement(competitionId, action, laneId),
        payload,
        expectedLaneIds,
        onPublished,
      }),
  };
}
