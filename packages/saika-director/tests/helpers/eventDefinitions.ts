// SPDX-License-Identifier: Apache-2.0
import {
  FileCompetitionResultsHandler,
  type ResultFilings,
  type Filing,
} from '@/main/modules/results/application/commands/FileCompetitionResultsHandler';
import type { IEventDefinitionReader } from '@/main/modules/championship';
import type { CompetitionTypeDefinition } from '@/shared/competitionTypes';

/** Every event the reader is asked for exists and uses this competition definition. */
export function eventsOf(definition: CompetitionTypeDefinition): IEventDefinitionReader {
  return { find: () => definition, get: () => definition };
}

/** Exercise one filing through the same definition check and dispatch as production. */
export function filingFor(events: Pick<IEventDefinitionReader, 'find'>, kind: keyof ResultFilings, filing: Filing) {
  const unexpected = {
    execute: () => {
      throw new Error('Unexpected result filing');
    },
  };
  return new FileCompetitionResultsHandler(events, {
    qualification: unexpected,
    final: unexpected,
    mixedTeamFinal: unexpected,
    [kind]: filing,
  });
}
