import type { CompetitionTypeDefinition } from './CompetitionTypeDefinition';

/** The result list a competition type files, and whether its subjects are athletes or Mixed Team pairs. */
export interface ResultKind {
  readonly scope: 'QUALIFICATION' | 'FINAL';
  readonly unit: 'INDIVIDUAL' | 'MIXED_TEAM';
}

/**
 * A Final files Final results (Mixed Team Final results for a Mixed pair format); every other round files
 * Qualification results.
 */
export function resultKindOf(definition: Pick<CompetitionTypeDefinition, 'config' | 'teamFormat'>): ResultKind {
  return {
    scope: definition.config.name === 'Final' ? 'FINAL' : 'QUALIFICATION',
    unit: definition.teamFormat === 'MIXED_PAIR' ? 'MIXED_TEAM' : 'INDIVIDUAL',
  };
}
