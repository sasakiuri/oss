/** Each module receives only the ServiceRegistry entries listed in its deps array. */

import type { EventForwardingRule, TransformerForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';

// Re-export for convenience
export type { EventForwardingRule, TransformerForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';

// ---------------------------------------------------------------------------
// ModuleOutput — what a module can return from register()
// ---------------------------------------------------------------------------

export interface LifecycleEntry {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface ModuleOutput {
  lifecycle?: LifecycleEntry[];
  eventForwarding?: (EventForwardingRule | TransformerForwardingRule)[];
}

// ---------------------------------------------------------------------------
// ModuleDefinition — generic, deps-driven
// ---------------------------------------------------------------------------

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
