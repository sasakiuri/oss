// SPDX-License-Identifier: Apache-2.0
import { DispatchBus, type DispatchHandler, type DispatchMiddleware, type DispatchToken } from './DispatchBus';

export interface CommandEffects {
  /** Modifies a competition or session captured by a reserve transfer. */
  readonly changesRun: boolean;
}

export interface CommandToken<Input, Output = void> extends DispatchToken<Input, Output>, CommandEffects {}

export function defineCommand<Input, Output = void>(
  name: string,
  effects: CommandEffects,
): CommandToken<Input, Output> {
  return { name, changesRun: effects.changesRun } as CommandToken<Input, Output>;
}

export type CommandHandler<Input, Output = void> = DispatchHandler<Input, Output>;
export type CommandMiddleware = DispatchMiddleware<[effects: CommandEffects]>;

export class CommandBus extends DispatchBus<CommandEffects, [CommandEffects]> {
  constructor() {
    // Reserve transfers depend on the effects declared at registration, even when called through an alias.
    super('command', (token) => [token]);
  }
}
