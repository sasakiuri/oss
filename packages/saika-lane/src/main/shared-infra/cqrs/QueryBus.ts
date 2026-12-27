// SPDX-License-Identifier: Apache-2.0
import { DispatchBus, type DispatchHandler, type DispatchMiddleware, type DispatchToken } from './DispatchBus';

export type QueryToken<Input, Output> = DispatchToken<Input, Output>;
export type QueryHandler<Input, Output> = DispatchHandler<Input, Output>;
export type QueryMiddleware = DispatchMiddleware<[]>;

export function defineQuery<Input, Output>(name: string): QueryToken<Input, Output> {
  return { name } as QueryToken<Input, Output>;
}

export class QueryBus extends DispatchBus {
  constructor() {
    super('query', () => []);
  }
}
