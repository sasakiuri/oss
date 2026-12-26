// SPDX-License-Identifier: Apache-2.0
import { Logger } from '@/shared/logging';

export type DispatchKind = 'Command' | 'Query';

/** Only the name is present at runtime. The other fields bind the token to one bus and handler signature. */
export interface DispatchToken<Kind extends DispatchKind, Input, Output> {
  readonly name: string;
  readonly _kind: Kind;
  readonly _input: Input;
  readonly _output: Output;
}

type Handler<Input, Output> = (input: Input) => Promise<Output>;

export interface DispatchMiddleware {
  execute<R>(name: string, input: unknown, next: () => Promise<R>): Promise<R>;
}

export abstract class DispatchBus<Kind extends DispatchKind> {
  private readonly handlers = new Map<string, Handler<unknown, unknown>>();
  private readonly middlewares: DispatchMiddleware[] = [];
  private readonly logger: Logger;
  protected constructor(readonly kind: Kind) {
    this.logger = Logger.create(`${kind}Bus`);
  }
  use(middleware: DispatchMiddleware): void {
    this.middlewares.push(middleware);
  }
  register<Input, Output>(token: DispatchToken<Kind, Input, Output>, handler: Handler<Input, Output>): void {
    const { name } = token;
    if (this.handlers.has(name)) {
      const target = `${this.kind.toLowerCase()} handler registration: "${name}"`;
      this.logger.error(`Duplicate ${target}`);
      throw new Error(`${this.kind}Bus: duplicate ${target}`);
    }
    this.handlers.set(name, handler as Handler<unknown, unknown>);
  }
  async execute<Input, Output>(token: DispatchToken<Kind, Input, Output>, input: Input): Promise<Output> {
    const { name } = token;
    const handler = this.handlers.get(name);
    if (!handler) throw new Error(`No handler registered for ${this.kind.toLowerCase()}: ${name}`);
    const chain = this.middlewares.reduceRight<() => Promise<unknown>>(
      (next, middleware) => () => middleware.execute(name, input, next),
      () => handler(input),
    );
    return chain() as Promise<Output>;
  }
}
