// SPDX-License-Identifier: MIT
import type { IEventDefinitionReader } from '@/main/modules/championship';
import type { CompetitionTypeDefinition } from '@/shared/competitionTypes';

/** Every event the reader is asked for exists and uses this competition definition. */
export function eventsOf(definition: CompetitionTypeDefinition): IEventDefinitionReader {
  return { find: () => definition, get: () => definition };
}
