// SPDX-License-Identifier: Apache-2.0
type ServiceName<Services> = keyof Services & string;

/** A module can use exactly the entries of the application registry it declares in deps. */
export interface ServiceModule<Services, Output, Dep extends ServiceName<Services> = ServiceName<Services>> {
  readonly name: string;
  readonly deps: readonly Dep[];
  register(context: Pick<Services, Dep>): Output | void;
}

/** Bind an application's registry and output once, leaving the dependency names to be inferred per module. */
export function moduleFactory<Services, Output>() {
  return function defineModule<const Dep extends ServiceName<Services>>(
    definition: ServiceModule<Services, Output, Dep>,
  ) {
    return definition;
  };
}

function pickServices<Services, Dep extends ServiceName<Services>>(registry: Services, deps: readonly Dep[]) {
  const context = {} as Pick<Services, Dep>;
  for (const dep of deps) context[dep] = registry[dep];
  return context;
}

/**
 * Check the whole catalog before any registration can install a handler. Read each module's services at the
 * point of registration. The application owns registration order, logging and the lifetime of the outputs.
 */
export function prepareModules<Services extends object, Output>(
  modules: readonly ServiceModule<Services, Output>[],
  registry: Services,
) {
  const names = new Set<string>();
  return modules.map((mod) => {
    if (names.has(mod.name)) throw new Error(`Duplicate module name: "${mod.name}"`);
    names.add(mod.name);
    for (const dep of mod.deps) {
      if (!Object.hasOwn(registry, dep) || registry[dep] === undefined) {
        throw new Error(`Module "${mod.name}" requires service "${dep}"`);
      }
    }
    return { name: mod.name, register: () => mod.register(pickServices(registry, mod.deps)) };
  });
}
