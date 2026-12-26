// SPDX-License-Identifier: Apache-2.0
/** Each module receives only the ServiceRegistry entries listed in its deps array. */

import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';

/** What a module hands back from register(). */
export interface ModuleOutput {
  /** The module's domain events the renderer receives, one rule per event. */
  readonly eventForwarding?: readonly EventForwardingRule[];
  /** Releases what the module started; runs when the main window closes. */
  readonly dispose?: () => void;
}

export interface ModuleDefinition<TDeps extends keyof ServiceRegistry = keyof ServiceRegistry> {
  readonly name: string;
  readonly deps: readonly TDeps[];
  register(ctx: Pick<ServiceRegistry, TDeps>): ModuleOutput | void;
}

/** Declares a module; the services `register` receives are inferred from `deps`. */
export function defineModule<const TDeps extends keyof ServiceRegistry>(
  definition: ModuleDefinition<TDeps>,
): ModuleDefinition<TDeps> {
  return definition;
}
