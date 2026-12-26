// SPDX-License-Identifier: Apache-2.0
/** Registers modules with the dependencies declared in their definitions and collects their outputs. */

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
    // Validate the entire catalog before any module installs handlers or listeners.
    const names = new Set<string>();
    for (const mod of modules) {
      if (names.has(mod.name)) throw new Error(`Duplicate module name: "${mod.name}"`);
      names.add(mod.name);
      for (const dep of mod.deps) {
        if (!Object.hasOwn(registry, dep) || registry[dep] === undefined) {
          throw new Error(`Module "${mod.name}" requires service "${dep}"`);
        }
      }
    }

    const eventForwarding: EventForwardingRule[] = [];
    const disposers: (() => void)[] = [];
    for (const mod of modules) {
      const ctx = {} as Record<keyof ServiceRegistry, ServiceRegistry[keyof ServiceRegistry]>;
      for (const dep of mod.deps) {
        ctx[dep] = registry[dep];
      }
      const output = mod.register(ctx as ServiceRegistry);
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
