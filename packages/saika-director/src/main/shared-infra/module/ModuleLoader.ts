/** Registers the static module catalog and collects module outputs. */

import { prepareModules } from '@sasakiuri/saika-platform/module-catalog';

import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';
import type {
  ModuleDefinition,
  LifecycleEntry,
  EventForwardingRule,
  TransformerForwardingRule,
} from './ModuleDefinition';
import { Logger } from '@/shared/logging';

const logger = Logger.create('ModuleLoader');

export interface ModuleLoadResult {
  readonly lifecycleEntries: LifecycleEntry[];
  readonly eventForwardingRules: (EventForwardingRule | TransformerForwardingRule)[];
}

export class ModuleLoader {
  load(modules: readonly ModuleDefinition[], registry: ServiceRegistry): ModuleLoadResult {
    const lifecycleEntries: LifecycleEntry[] = [];
    const eventForwardingRules: (EventForwardingRule | TransformerForwardingRule)[] = [];

    for (const mod of prepareModules(modules, registry)) {
      logger.info(`Loading module: ${mod.name}`);
      const output = mod.register();
      if (output) {
        if (output.lifecycle) lifecycleEntries.push(...output.lifecycle);
        if (output.eventForwarding) eventForwardingRules.push(...output.eventForwarding);
      }
    }

    return { lifecycleEntries, eventForwardingRules };
  }
}
