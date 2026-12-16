// SPDX-License-Identifier: MIT
/** Each module receives only the ServiceRegistry entries listed in its deps array. */

import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';

export interface ModuleDefinition<TDeps extends keyof ServiceRegistry = keyof ServiceRegistry> {
  readonly name: string;
  readonly deps: readonly TDeps[];
  register(ctx: Pick<ServiceRegistry, TDeps>): void;
}

/** Declares a module; the services `register` receives are inferred from `deps`. */
export function defineModule<const TDeps extends keyof ServiceRegistry>(
  definition: ModuleDefinition<TDeps>,
): ModuleDefinition<TDeps> {
  return definition;
}
