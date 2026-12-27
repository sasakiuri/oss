import { ISSF_2026_ARMIX_FINAL } from '@sasakiuri/saika-rules';
import { describe, expect, it, vi } from 'vitest';

import { FileCompetitionResultsHandler } from '@/main/modules/results/application/commands/FileCompetitionResultsHandler';
import { competitionTypeFromRulePack, type CompetitionTypeDefinition } from '@/shared/competitionTypes';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { BR60S_FINAL } from '@/shared/competitionTypes/definitions/BR60S_FINAL';

const command = {
  competitionId: '11111111-1111-4111-8111-111111111111',
  competitionTypeId: 'ANY',
  eventId: '22222222-2222-4222-8222-222222222222',
  relayNumber: 1,
  lanes: [],
};

function dispatch(definition: CompetitionTypeDefinition | null) {
  const filed = (name: string) => ({ execute: vi.fn(async () => ({ savedCount: 1, errors: [name] })) });
  const filings = { qualification: filed('qualification'), final: filed('final'), mixedTeamFinal: filed('mixed') };
  return { filings, handler: new FileCompetitionResultsHandler({ find: () => definition }, filings) };
}

describe('FileCompetitionResultsHandler', () => {
  it.each([
    ['a Qualification', BR60S, 'qualification'],
    ['an individual Final', BR60S_FINAL, 'final'],
    ['a Mixed Team Final', competitionTypeFromRulePack(ISSF_2026_ARMIX_FINAL), 'mixed'],
  ])('files %s event by its own filing', async (_case, definition, filing) => {
    const { handler, filings } = dispatch(definition);
    const input = { ...command, competitionTypeId: definition.id };
    await expect(handler.execute(input)).resolves.toEqual({ savedCount: 1, errors: [filing] });
    expect(Object.values(filings).flatMap((file) => file.execute.mock.calls)).toEqual([[input, definition]]);
    await expect(handler.execute(command)).resolves.toMatchObject({
      savedCount: 0,
      errors: [expect.stringContaining(definition.id)],
    });
    expect(Object.values(filings).filter((file) => file.execute.mock.calls.length > 0)).toHaveLength(1);
  });

  it('refuses duplicate Lane snapshots before a Qualification filing', async () => {
    const { handler, filings } = dispatch(BR60S);
    const lane = { laneId: '33333333-3333-4333-8333-333333333333', assignment: null, score: null, shots: [] };
    await expect(
      handler.execute({ ...command, competitionTypeId: BR60S.id, lanes: [lane, { ...lane }] }),
    ).resolves.toEqual({
      savedCount: 0,
      errors: ['Relay contains multiple snapshots for the same Lane'],
    });
    expect(filings.qualification.execute).not.toHaveBeenCalled();
  });

  it('refuses an unknown event before any filing', async () => {
    const { handler, filings } = dispatch(null);
    await expect(handler.execute(command)).resolves.toEqual({
      savedCount: 0,
      errors: [`Event ${command.eventId} not found`],
    });
    expect(Object.values(filings).every((file) => file.execute.mock.calls.length === 0)).toBe(true);
  });
});
