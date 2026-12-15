import { ISSF_2026_RULE_PACKS, JRSF_2026_RULE_PACKS } from '@sasakiuri/saika-rules';

import type { CompetitionTypeDefinition } from './CompetitionTypeDefinition';
import { BP60 } from './definitions/BP60';
import { BR60S } from './definitions/BR60S';
import { competitionTypeFromRulePack } from './fromRulePack';

/** The built-in competition types: the hand-written Beam qualifications and the definition of every Rule Pack. */
export function builtinCompetitionTypeDefinitions(): CompetitionTypeDefinition[] {
  return [
    BR60S,
    BP60,
    ...[...ISSF_2026_RULE_PACKS, ...JRSF_2026_RULE_PACKS].map((pack) =>
      competitionTypeFromRulePack(pack, {
        includeTeamResults: pack.round !== 'FINAL' || pack.capabilities.team !== undefined,
      }),
    ),
  ];
}
