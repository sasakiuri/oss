// SPDX-License-Identifier: Apache-2.0
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { getLogger } from '@/main/shared-infra/logging/createLogger';

/** Only the name is needed at runtime. The other fields bind input and output types to a handler. */
export interface DispatchToken<Input, Output> {
  readonly name: string;
  readonly _input: Input;
  readonly _output: Output;
}

export type DispatchHandler<Input, Output> = (input: Input) => Promise<Output>;

export interface DispatchMiddleware<Extra extends unknown[]> {
  execute<R>(name: string, input: unknown, next: () => Promise<R>, ...extra: Extra): Promise<R>;
}

/** Each bus owns its registry. Only a registered token can supply extra arguments to middleware. */
export abstract class DispatchBus<Metadata = unknown, Extra extends unknown[] = []> {
  private readonly handlers = new Map<string, { handler: DispatchHandler<unknown, unknown>; extra: Extra }>();
  private readonly middlewares: DispatchMiddleware<Extra>[] = [];

  protected constructor(
    private readonly kind: 'command' | 'query',
    private readonly middlewareArgs: (token: Metadata) => Extra,
  ) {}

  use(middleware: DispatchMiddleware<Extra>): void {
    this.middlewares.push(middleware);
  }

  register<Input, Output>(
    token: DispatchToken<Input, Output> & Metadata,
    handler: DispatchHandler<Input, Output>,
  ): void {
    const { name } = token;
    if (this.handlers.has(name)) {
      const detail = `Duplicate ${this.kind} handler registration: "${name}"`;
      getLogger().error(detail);
      const code = this.kind === 'command' ? 'COMMAND_DUPLICATE_HANDLER' : 'QUERY_DUPLICATE_HANDLER';
      throw ErrorCatalog.createError(code, { detail });
    }
    this.handlers.set(name, {
      handler: handler as DispatchHandler<unknown, unknown>,
      extra: this.middlewareArgs(token),
    });
  }

  async execute<Input, Output>(token: DispatchToken<Input, Output> & Metadata, input: Input): Promise<Output> {
    const { name } = token;
    const registration = this.handlers.get(name);
    if (!registration) {
      const code = this.kind === 'command' ? 'COMMAND_HANDLER_NOT_FOUND' : 'QUERY_HANDLER_NOT_FOUND';
      throw ErrorCatalog.createError(code, { detail: `No handler registered for ${this.kind}: ${name}` });
    }

    const { handler, extra } = registration;
    const chain = this.middlewares.reduceRight<() => Promise<unknown>>(
      (next, middleware) => () => middleware.execute(name, input, next, ...extra),
      () => handler(input),
    );
    return chain() as Promise<Output>;
  }
}
