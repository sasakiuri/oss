// SPDX-License-Identifier: Apache-2.0
import type { MqttCommandAction } from '@sasakiuri/saika-protocol/commands';
import type { CommandBatchResult, CommandExecutionResult } from './DirectorMqttTypes';

/** Keep partial batch failures in the same Lane result format as acknowledged commands. */
export function createLaneCommandFailure<Action extends MqttCommandAction>(input: {
  commandId?: string;
  action: Action;
  laneId: string;
  code: 'MQTT_PUBLISH_FAILED' | 'RANGE_COMMAND_FAILED' | 'SAFETY_COMMAND_FAILED';
  error: unknown;
}): CommandExecutionResult<Action> {
  return {
    commandId: input.commandId ?? crypto.randomUUID(),
    action: input.action,
    success: false,
    lanes: [
      {
        laneId: input.laneId,
        status: 'error',
        error: {
          code: input.code,
          message: input.error instanceof Error ? input.error.message : String(input.error),
        },
      },
    ],
  };
}

/**
 * Sends one command per Lane at the same time. A rejected Lane command becomes that Lane's failure
 * result, so the other Lanes' outcomes are kept; an error thrown before `run` returns a promise
 * rejects the whole batch.
 */
export async function fanOutLaneCommands<Action extends MqttCommandAction>(
  laneIds: readonly string[],
  run: (laneId: string) => Promise<CommandExecutionResult<Action>>,
  onFailure: (laneId: string, error: unknown) => CommandExecutionResult<Action>,
): Promise<CommandBatchResult<Action>> {
  const commands = await Promise.all(
    laneIds.map((laneId) => run(laneId).catch((error: unknown) => onFailure(laneId, error))),
  );
  return { success: commands.every((command) => command.success), commands };
}
