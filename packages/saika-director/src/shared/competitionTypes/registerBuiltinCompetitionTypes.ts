import { builtinCompetitionTypeDefinitions } from './builtinCompetitionTypes';
import type { CompetitionTypeRegistry } from './CompetitionTypeRegistry';
import { IssfStandardStrategy } from './strategies/IssfStandardStrategy';

/** Registers the built-in competition types and strategies. */
export function registerBuiltinCompetitionTypes(registry: CompetitionTypeRegistry): void {
  registry.registerStrategy(new IssfStandardStrategy());
  for (const definition of builtinCompetitionTypeDefinitions()) registry.register(definition);
}
