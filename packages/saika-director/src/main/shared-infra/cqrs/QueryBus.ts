// SPDX-License-Identifier: Apache-2.0
import { DispatchBus, type DispatchToken } from './DispatchBus';
type QueryToken<Input, Output> = DispatchToken<'Query', Input, Output>;

export function defineQuery<Input, Output>(name: string): QueryToken<Input, Output> {
  return { name } as QueryToken<Input, Output>;
}

export class QueryBus extends DispatchBus<'Query'> {
  constructor() {
    super('Query');
  }
}
