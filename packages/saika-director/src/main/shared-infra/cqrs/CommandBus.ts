// SPDX-License-Identifier: Apache-2.0
import { DispatchBus, type DispatchToken } from './DispatchBus';
export type CommandToken<Input, Output = void> = DispatchToken<'Command', Input, Output>;
export type CommandHandler<Input, Output = void> = (input: Input) => Promise<Output>;

export function defineCommand<Input, Output = void>(name: string): CommandToken<Input, Output> {
  return { name } as CommandToken<Input, Output>;
}

export class CommandBus extends DispatchBus<'Command'> {
  constructor() {
    super('Command');
  }
}
