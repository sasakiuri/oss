import { describe, expect, it } from 'vitest';
import { ISSF_2026_AR60, RulePackRegistry } from '@sasakiuri/saika-rules';

import { RulePackResultPublicationPolicyResolver } from '@/main/modules/result-publication/infra/RulePackResultPublicationPolicyResolver';
import { competitionTypeFromRulePack } from '@/shared/competitionTypes';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { eventsOf } from '../../../../helpers/eventDefinitions';

describe('RulePackResultPublicationPolicyResolver', () => {
  it('uses the Rule Pack pinned by the event competition definition', async () => {
    const resolver = new RulePackResultPublicationPolicyResolver(
      eventsOf(competitionTypeFromRulePack(ISSF_2026_AR60)),
      new RulePackRegistry([ISSF_2026_AR60]),
      { scoreProtestWindowMs: 1 },
    );

    await expect(resolver.resolve('event-1', 'QUALIFICATION')).resolves.toEqual({
      scoreProtestWindowMs: 600_000,
    });
  });

  it('keeps local competition definitions on an injected fallback policy', async () => {
    const resolver = new RulePackResultPublicationPolicyResolver(eventsOf(BR60S), new RulePackRegistry(), {
      scoreProtestWindowMs: 300_000,
    });

    await expect(resolver.resolve('event-1', 'QUALIFICATION')).resolves.toEqual({
      scoreProtestWindowMs: 300_000,
    });
  });
});
