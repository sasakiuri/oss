import { describe, expect, it } from 'vitest';

import {
  assertRecordCode,
  assertRecordTransition,
  recordClaimStatus,
  requiredResultsBookSigners,
} from '@/main/modules/results-books';

describe('ResultsBookPolicy', () => {
  it('requires every active TD and Jury Chairman as a Results Book signer', () => {
    const officials = [
      { appointmentId: 'td-1', role: 'TECHNICAL_DELEGATE' as const, officialName: 'TD A', organization: null },
      { appointmentId: 'jury-1', role: 'RTS_JURY_CHAIR' as const, officialName: 'Chair A', organization: null },
      { appointmentId: 'jury-2', role: 'RANGE_JURY_CHAIR' as const, officialName: 'Chair B', organization: null },
      { appointmentId: 'ro-1', role: 'RANGE_OFFICER' as const, officialName: 'RO A', organization: null },
    ];

    expect(requiredResultsBookSigners(officials).map((official) => official.appointmentId)).toEqual([
      'td-1',
      'jury-1',
      'jury-2',
    ]);
  });

  it('validates record scope, threshold and Olympic Games declarations', () => {
    expect(() =>
      assertRecordCode({
        code: 'QWR',
        resultScope: 'QUALIFICATION',
        resultBasis: 'QUALIFICATION_OR_ELIMINATION',
        scoreX10: 6324,
        benchmarkScoreX10: 6323,
        olympicGamesConfirmed: false,
      }),
    ).not.toThrow();
    expect(() =>
      assertRecordCode({
        code: 'EQWR',
        resultScope: 'QUALIFICATION',
        resultBasis: 'QUALIFICATION_OR_ELIMINATION',
        scoreX10: 6324,
        benchmarkScoreX10: 6323,
        olympicGamesConfirmed: false,
      }),
    ).toThrow('equal');
    expect(() =>
      assertRecordCode({
        code: 'OR',
        resultScope: 'FINAL',
        resultBasis: 'FINAL',
        scoreX10: 2529,
        benchmarkScoreX10: 2528,
        olympicGamesConfirmed: false,
      }),
    ).toThrow('Olympic Games');
    expect(() =>
      assertRecordCode({
        code: 'WR',
        resultScope: 'QUALIFICATION',
        resultBasis: 'QUALIFICATION_OR_ELIMINATION',
        scoreX10: 6324,
        benchmarkScoreX10: 6323,
        olympicGamesConfirmed: false,
      }),
    ).toThrow('record result basis');
    expect(() =>
      assertRecordCode({
        code: 'WRJ',
        resultScope: 'QUALIFICATION',
        resultBasis: 'RECOGNIZED_NO_FINAL_TOTAL',
        scoreX10: 6324,
        benchmarkScoreX10: 6323,
        olympicGamesConfirmed: false,
      }),
    ).not.toThrow();
    expect(() =>
      assertRecordCode({
        code: 'OR',
        resultScope: 'QUALIFICATION',
        resultBasis: 'RECOGNIZED_NO_FINAL_TOTAL',
        scoreX10: 6324,
        benchmarkScoreX10: 6323,
        olympicGamesConfirmed: true,
      }),
    ).toThrow('recognized non-Olympic');
  });

  it('enforces the TD, submission and Technical Committee sequence', () => {
    expect(recordClaimStatus([])).toBe('DRAFT');
    expect(() => assertRecordTransition('DRAFT', 'SUBMITTED')).toThrow('TD confirmation');
    expect(() => assertRecordTransition('DRAFT', 'TD_CONFIRMED')).not.toThrow();
    expect(() => assertRecordTransition('TD_CONFIRMED', 'SUBMITTED')).not.toThrow();
    expect(() => assertRecordTransition('SUBMITTED', 'TECHNICAL_COMMITTEE_VERIFIED')).not.toThrow();
    expect(() => assertRecordTransition('VERIFIED', 'VOID')).not.toThrow();
    expect(() => assertRecordTransition('VERIFIED', 'REJECTED')).toThrow('final');

    expect(
      recordClaimStatus([{ type: 'TD_CONFIRMED' }, { type: 'SUBMITTED' }, { type: 'REJECTED' }, { type: 'REOPENED' }]),
    ).toBe('DRAFT');
  });
});

describe('record claim rules', () => {
  function accepts(validate: () => void) {
    try {
      validate();
      return true;
    } catch (error) {
      if (!(error instanceof Error) || !/record result basis|recognized non-Olympic/.test(error.message)) throw error;
      return false;
    }
  }
  const outcomes = {
    TD_CONFIRMED: 'TD_CONFIRMED',
    SUBMITTED: 'SUBMITTED',
    TECHNICAL_COMMITTEE_VERIFIED: 'VERIFIED',
    REJECTED: 'REJECTED',
    REOPENED: 'DRAFT',
    VOID: 'VOID',
  } as const;
  const entries = Object.keys(outcomes) as (keyof typeof outcomes)[];
  it.each([
    ['DRAFT', ['TD_CONFIRMED', 'VOID']],
    ['TD_CONFIRMED', ['SUBMITTED', 'VOID']],
    ['SUBMITTED', ['TECHNICAL_COMMITTEE_VERIFIED', 'REJECTED', 'VOID']],
    ['REJECTED', ['REOPENED', 'VOID']],
    ['VERIFIED', ['VOID']],
    ['VOID', []],
  ] as const)('accepts only the permitted transitions from %s', (status, allowed: readonly string[]) => {
    for (const type of entries.filter((type) => allowed.includes(type))) {
      expect(() => assertRecordTransition(status, type)).not.toThrow();
      expect(recordClaimStatus([{ type }])).toBe(outcomes[type]);
    }
    for (const type of entries.filter((type) => !allowed.includes(type))) {
      expect(() => assertRecordTransition(status, type)).toThrow(
        status === 'VOID' || status === 'VERIFIED' ? /is final/ : /./,
      );
    }
  });
  it.each([
    ['WR', 'EWR', false, true],
    ['WRJ', 'EWRJ', false, true],
    ['OR', 'EOR', false, false],
    ['QWR', 'EQWR', true, false],
    ['QWRJ', 'EQWRJ', true, false],
    ['QOR', 'EQOR', true, false],
  ] as const)('matches %s and %s to their result sources', (newRecord, equalRecord, qualification, withoutFinal) => {
    for (const code of [newRecord, equalRecord]) {
      for (const resultBasis of ['QUALIFICATION_OR_ELIMINATION', 'FINAL', 'RECOGNIZED_NO_FINAL_TOTAL'] as const) {
        const validate = () =>
          assertRecordCode({
            code,
            resultBasis,
            resultScope: resultBasis === 'FINAL' ? 'FINAL' : 'QUALIFICATION',
            scoreX10: code === newRecord ? 301 : 300,
            benchmarkScoreX10: 300,
            olympicGamesConfirmed: true,
          });
        const allowed =
          resultBasis === 'QUALIFICATION_OR_ELIMINATION'
            ? qualification
            : resultBasis === 'FINAL'
              ? !qualification
              : withoutFinal;
        expect(accepts(validate)).toBe(allowed);
      }
    }
  });
});
