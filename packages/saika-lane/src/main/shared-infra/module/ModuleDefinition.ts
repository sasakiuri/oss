// SPDX-License-Identifier: Apache-2.0
/** Each module receives only the ServiceRegistry entries listed in its deps array. */

import { moduleFactory, type ServiceModule } from '@sasakiuri/saika-platform/module-catalog';

import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';

/** What a module hands back from register(). */
export interface ModuleOutput {
  /** The module's domain events the renderer receives, one rule per event. */
  readonly eventForwarding?: readonly EventForwardingRule[];
  /** Releases what the module started; runs when the main window closes. */
  readonly dispose?: () => void;
}

export type ModuleDefinition<Dep extends keyof ServiceRegistry = keyof ServiceRegistry> = ServiceModule<
  ServiceRegistry,
  ModuleOutput,
  Dep
>;

export const defineModule = moduleFactory<ServiceRegistry, ModuleOutput>();
