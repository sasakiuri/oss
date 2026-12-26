// SPDX-License-Identifier: Apache-2.0
/** Command tokens associate handler input and output types at compile time. */

import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { getLogger } from '@/main/shared-infra/logging/createLogger';

export interface CommandEffects {
  /** Modifies a competition or session captured by a reserve transfer. */
  readonly changesRun: boolean;
}

/** Token for type-safe command dispatch */
export interface CommandToken<TInput, TOutput = void> extends CommandEffects {
  readonly name: string;
  /** @internal phantom type */
  readonly _input: TInput;
  /** @internal phantom type */
  readonly _output: TOutput;
}

/** Define a command token */
export function defineCommand<TInput, TOutput = void>(
  name: string,
  effects: CommandEffects,
): CommandToken<TInput, TOutput> {
  return { name, changesRun: effects.changesRun } as CommandToken<TInput, TOutput>;
}

export type CommandHandler<T, R = void> = (command: T) => Promise<R>;

export interface CommandMiddleware {
  execute<R>(name: string, cmd: unknown, next: () => Promise<R>, effects: CommandEffects): Promise<R>;
}

export class CommandBus {
  private handlers = new Map<string, { handler: CommandHandler<unknown, unknown>; effects: CommandEffects }>();
  private middlewares: CommandMiddleware[] = [];

  use(middleware: CommandMiddleware): void {
    this.middlewares.push(middleware);
  }

  register<TInput, TOutput>(token: CommandToken<TInput, TOutput>, handler: CommandHandler<TInput, TOutput>): void {
    const name = token.name;
    if (this.handlers.has(name)) {
      const logger = getLogger();
      logger.error(`Duplicate command handler registration: "${name}"`);
      throw ErrorCatalog.createError('COMMAND_DUPLICATE_HANDLER', {
        detail: `Duplicate command handler registration: "${name}"`,
      });
    }
    this.handlers.set(name, { handler: handler as CommandHandler<unknown, unknown>, effects: token });
  }

  async execute<TInput, TOutput>(token: CommandToken<TInput, TOutput>, command: TInput): Promise<TOutput> {
    const name = token.name;
    const registration = this.handlers.get(name);
    if (!registration) {
      throw ErrorCatalog.createError('COMMAND_HANDLER_NOT_FOUND', {
        detail: `No handler registered for command: ${name}`,
      });
    }

    const { handler, effects } = registration;
    const chain = this.middlewares.reduceRight<() => Promise<unknown>>(
      (next, mw) => () => mw.execute(name, command, next, effects),
      () => handler(command),
    );

    return chain() as Promise<TOutput>;
  }
}
