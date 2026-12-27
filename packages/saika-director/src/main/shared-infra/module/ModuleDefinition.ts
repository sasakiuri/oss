/** Each module receives only the ServiceRegistry entries listed in its deps array. */

import { moduleFactory, type ServiceModule } from '@sasakiuri/saika-platform/module-catalog';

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

export type ModuleDefinition<Dep extends keyof ServiceRegistry = keyof ServiceRegistry> = ServiceModule<
  ServiceRegistry,
  ModuleOutput,
  Dep
>;

export const defineModule = moduleFactory<ServiceRegistry, ModuleOutput>();
