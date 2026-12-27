// SPDX-License-Identifier: Apache-2.0
/** Registers modules with the dependencies declared in their definitions and collects their outputs. */

import { prepareModules } from '@sasakiuri/saika-platform/module-catalog';

import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import type { ModuleDefinition } from '@/main/shared-infra/module/ModuleDefinition';

import type { ServiceRegistry } from './ServiceRegistry';

export interface LoadedModules {
  /** Every module's renderer event forwarding, in registration order. */
  readonly eventForwarding: readonly EventForwardingRule[];
  /** Runs every module's dispose, the last registered module first. */
  dispose(): void;
}

export class ModuleLoader {
  load(modules: readonly ModuleDefinition[], registry: ServiceRegistry): LoadedModules {
    const eventForwarding: EventForwardingRule[] = [];
    const disposers: (() => void)[] = [];
    for (const mod of prepareModules(modules, registry)) {
      const output = mod.register();
      if (output) {
        if (output.eventForwarding) eventForwarding.push(...output.eventForwarding);
        if (output.dispose) disposers.unshift(output.dispose);
      }
      getLogger().debug(`Module "${mod.name}" loaded`, 'module');
    }

    return {
      eventForwarding,
      dispose: () => {
        for (const dispose of disposers) dispose();
      },
    };
  }
}
