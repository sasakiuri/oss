import { describe, expect, it } from 'vitest';

import {
  finalRecoveryDecisions,
  finalRecoveryFiringRemedy,
  FinalRecoveryEntry,
  is25mFinalProfile,
  isP25FinalEstReplacement,
} from '@/main/modules/final-recoveries';

const CASE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function entry(type: FinalRecoveryEntry['type'], statement: string): FinalRecoveryEntry {
  return FinalRecoveryEntry.create({
    caseId: CASE_ID,
    type,
    statement,
    officialName: 'Jury',
    ...(type === 'JURY_RULING' ? { classification: 'ALLOWABLE_MALFUNCTION' as const } : {}),
    ...(type === 'REMEDY_AUTHORIZED' ? { remedy: 'REPEAT_SERIES' as const, shotCount: 5 } : {}),
  });
}

describe('Final recovery decisions', () => {
  it('reads the latest ruling, authorization and completion of a case', () => {
    const entries = [
      entry('JURY_RULING', 'first ruling'),
      entry('REMEDY_AUTHORIZED', 'first authorization'),
      entry('JURY_RULING', 'second ruling'),
      entry('REMEDY_AUTHORIZED', 'second authorization'),
    ];

    expect(finalRecoveryDecisions(entries)).toMatchObject({
      ruling: { statement: 'second ruling' },
      authorization: { statement: 'second authorization' },
      completion: undefined,
    });
  });

  it('names the 25m Final profiles, their firing remedy and the P25 EST replacement', () => {
    expect(is25mFinalProfile('PISTOL_25M_RAPID_FIRE')).toBe(true);
    expect(is25mFinalProfile('PISTOL_25M_WOMEN')).toBe(true);
    expect(is25mFinalProfile('GENERAL')).toBe(false);
    expect(finalRecoveryFiringRemedy('PISTOL_25M_RAPID_FIRE')).toBe('REPEAT_SERIES');
    expect(finalRecoveryFiringRemedy('PISTOL_25M_WOMEN')).toBe('COMPLETE_SERIES');
    expect(isP25FinalEstReplacement({ incidentType: 'EST_FAILURE', procedureProfile: 'PISTOL_25M_WOMEN' })).toBe(true);
    expect(isP25FinalEstReplacement({ incidentType: 'EST_FAILURE', procedureProfile: 'PISTOL_25M_RAPID_FIRE' })).toBe(
      false,
    );
    expect(isP25FinalEstReplacement({ procedureProfile: 'PISTOL_25M_WOMEN' })).toBe(false);
  });
});
