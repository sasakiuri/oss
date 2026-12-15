import { VISTA_EVENT_CODES } from '@sasakiuri/saika-protocol/Vista';
import { describe, expect, it } from 'vitest';

import { vistaResultScope } from '@/main/modules/vista/application/directorVistaDefinition';
import { resultKindOf } from '@/shared/competitionTypes';
import { builtinCompetitionTypeDefinitions } from '@/shared/competitionTypes/builtinCompetitionTypes';
import { BP60_FINAL } from '@/shared/competitionTypes/definitions/BP60_FINAL';
import { BR60S_FINAL } from '@/shared/competitionTypes/definitions/BR60S_FINAL';

const definitions = [...builtinCompetitionTypeDefinitions(), BR60S_FINAL, BP60_FINAL];

describe('resultKindOf', () => {
  it('files Final results only for Finals and Qualification results for every other round', () => {
    expect(definitions.map((definition) => [definition.id, resultKindOf(definition).scope])).toEqual(
      definitions.map((definition) => [definition.id, definition.config.name === 'Final' ? 'FINAL' : 'QUALIFICATION']),
    );
    expect(new Set(definitions.map((definition) => definition.config.name))).toEqual(
      new Set(['Qualification', 'Final', 'Elimination']),
    );
  });

  it('marks the Mixed pair formats as Mixed Team results', () => {
    const mixed = definitions.filter((definition) => resultKindOf(definition).unit === 'MIXED_TEAM');
    expect(mixed.length).toBeGreaterThan(0);
    expect(mixed.every((definition) => definition.teamFormat === 'MIXED_PAIR')).toBe(true);
  });

  it('agrees with the Vista event code for each Vista competition', () => {
    expect(
      VISTA_EVENT_CODES.map((code) => [code, resultKindOf(definitions.find((candidate) => candidate.id === code)!)]),
    ).toEqual(VISTA_EVENT_CODES.map((code) => [code, { scope: vistaResultScope(code), unit: 'INDIVIDUAL' }]));
  });
});
