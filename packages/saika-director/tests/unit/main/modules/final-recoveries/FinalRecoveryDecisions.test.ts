import { describe, expect, it } from 'vitest';

import {
  finalRecoveryDecisions,
  finalRecoveryFiringRemedy,
  FinalRecoveryEntry,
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
  it('preserves separate time and shot allowances with both timestamps', () => {
    const props = {
      id: 'remedy',
      caseId: CASE_ID,
      type: 'REMEDY_AUTHORIZED',
      statement: 'Repeat',
      officialName: 'Jury',
      remedy: 'REPEAT_SERIES',
      remainingTimeSeconds: 8,
      grantedTimeSeconds: 12,
      shotCount: 5,
      occurredAt: new Date('2026-08-31T01:00:00Z'),
      recordedAt: new Date('2026-08-31T01:01:00Z'),
    } as const;
    const recorded = FinalRecoveryEntry.reconstruct(props);
    expect(recorded).toEqual({ ...props, classification: null, ruleReference: null });
    expect(recorded.occurredAt).not.toBe(props.occurredAt);
    expect(recorded.recordedAt).not.toBe(props.recordedAt);
    expect(Object.isFrozen(recorded)).toBe(true);
  });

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

  it('preserves the exact decision entries in ledger order across notes and later completions', () => {
    const ruling = entry('JURY_RULING', 'ruling');
    const authorization = entry('REMEDY_AUTHORIZED', 'authorization');
    const completion = entry('COMPLETED', 'corrected completion');
    const entries = Object.freeze([
      ruling,
      authorization,
      entry('COMPLETED', 'first completion'),
      entry('NOTE', 'review completed'),
      completion,
      entry('NOTE', 'correction recorded'),
    ]);
    const selected = finalRecoveryDecisions(entries);
    expect(selected.ruling).toBe(ruling);
    expect(selected.authorization).toBe(authorization);
    expect(selected.completion).toBe(completion);
    expect(finalRecoveryDecisions([])).toEqual({ ruling: undefined, authorization: undefined, completion: undefined });
  });

  it('names the firing remedy of the 25m Final profiles and the P25 EST replacement', () => {
    expect(finalRecoveryFiringRemedy('PISTOL_25M_RAPID_FIRE')).toBe('REPEAT_SERIES');
    expect(finalRecoveryFiringRemedy('PISTOL_25M_WOMEN')).toBe('COMPLETE_SERIES');
    expect(isP25FinalEstReplacement({ incidentType: 'EST_FAILURE', procedureProfile: 'PISTOL_25M_WOMEN' })).toBe(true);
    expect(isP25FinalEstReplacement({ incidentType: 'EST_FAILURE', procedureProfile: 'PISTOL_25M_RAPID_FIRE' })).toBe(
      false,
    );
    expect(isP25FinalEstReplacement({ procedureProfile: 'PISTOL_25M_WOMEN' })).toBe(false);
  });
});
