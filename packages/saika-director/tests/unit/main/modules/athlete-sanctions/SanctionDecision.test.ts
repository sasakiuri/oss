import { describe, expect, it } from 'vitest';
import {
  SanctionDecision,
  selectEffectiveSanction,
  type SanctionAuthorization,
  type SanctionClassificationCode,
  type SanctionScope,
} from '@/main/modules/athlete-sanctions/domain/SanctionDecision';

function decision(
  id: string,
  classificationCode: SanctionClassificationCode,
  scope: SanctionScope,
  basis: SanctionAuthorization['basis'],
  officialRole: SanctionAuthorization['officialRole'],
) {
  return SanctionDecision.impose({
    id,
    athleteIdentityId: 'athlete',
    sourceEventId: 'event',
    classificationCode,
    scope,
    authorization: {
      basis,
      officialRole,
      officialName: 'Jury',
      authorityReference: 'Minutes',
      mode: 'MANUAL_ATTESTATION',
      officialActorId: null,
    },
    ruleReference: '6',
    publicRemark: id,
    decidedAt: new Date(0),
  });
}

describe('Sanction decisions', () => {
  it('uses classification before time and ID and accepts both DSQ authorities', () => {
    const first = decision('a', 'DSQ', 'EVENT', 'JURY_MAJORITY', 'JURY_MEMBER');
    const last = decision('z', 'DSQ', 'EVENT', 'POST_COMPETITION_CHECK', 'EQUIPMENT_CONTROL_JURY');
    const barred = decision('b', 'DQB', 'CHAMPIONSHIP', 'JURY_MAJORITY', 'JURY_MEMBER');
    const doping = decision('c', 'AD_DSQ', 'CHAMPIONSHIP', 'ANTI_DOPING_DECISION', 'ANTI_DOPING_AUTHORITY');
    expect(Object.isFrozen(first.authorization)).toBe(true);
    expect(Object.isFrozen(first)).toBe(true);
    expect(selectEffectiveSanction([last, first])).toBe(last);
    expect(selectEffectiveSanction([last, first, barred])).toBe(barred);
    expect(selectEffectiveSanction([barred, last, doping])).toBe(doping);
  });
  it.each([
    ['DSQ', 'CHAMPIONSHIP', 'ANTI_DOPING_DECISION', 'JURY_MEMBER', 'DSQ must apply to every phase of one event'],
    ['DQB', 'EVENT', 'POST_COMPETITION_CHECK', 'JURY_MEMBER', 'DQB must apply to every event in the Championship'],
    [
      'DSQ',
      'EVENT',
      'ANTI_DOPING_DECISION',
      'JURY_MEMBER',
      'DSQ requires a Jury-majority or post-competition-check authority basis',
    ],
    [
      'AD_DSQ',
      'CHAMPIONSHIP',
      'JURY_MAJORITY',
      'EQUIPMENT_CONTROL_JURY',
      'AD-DSQ requires an anti-doping decision authority basis',
    ],
    ['DQB', 'CHAMPIONSHIP', 'POST_COMPETITION_CHECK', 'JURY_MEMBER', 'DQB requires a Jury-majority authority basis'],
    [
      'DSQ',
      'EVENT',
      'POST_COMPETITION_CHECK',
      'JURY_MEMBER',
      'A post-competition check must be recorded by Equipment Control Jury',
    ],
    [
      'DQB',
      'CHAMPIONSHIP',
      'JURY_MAJORITY',
      'ANTI_DOPING_AUTHORITY',
      'A Jury-majority decision must be recorded by a Jury Member',
    ],
    [
      'AD_DSQ',
      'CHAMPIONSHIP',
      'ANTI_DOPING_DECISION',
      'JURY_MEMBER',
      'An anti-doping decision must be recorded by the anti-doping authority',
    ],
  ] as const)('checks scope, basis and role in order for %s %s %s %s', (code, scope, basis, role, message) => {
    expect(() => decision('a', code, scope, basis, role)).toThrow(message);
  });
});
