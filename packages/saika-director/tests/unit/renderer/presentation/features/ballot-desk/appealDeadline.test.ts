// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { compareAppealDeadline } from '@/renderer/presentation/features/ballot-desk/appealDeadline';

const time = (occurredAt: string, uncertaintyMs: string | null = '0') => ({
  occurredAt,
  uncertaintyMs,
  basis: 'RECEIPT' as const,
});
const cutoff = '2026-12-02T11:40:00.120Z';
const fixed = { trigger: 'FIXED_TIME', fixedAt: cutoff, durationSeconds: null, boundary: 'INCLUSIVE' } as const;

describe('archived appeal receipt deadline comparisons', () => {
  it('compares long UTC fractions without moving leading zeros into the whole milliseconds', () => {
    const first = { ...fixed, fixedAt: '2026-12-02T11:40:00.001Z' };
    const padded = '2026-12-02T11:40:00.00100000000Z';
    expect(compareAppealDeadline(first, time(padded), null)).toBe('Within the stated time limit');
    expect(compareAppealDeadline({ ...first, boundary: 'EXCLUSIVE' }, time(padded), null)).toBe(
      'After the stated time limit',
    );
    expect(compareAppealDeadline({ ...first, fixedAt: padded }, time('2026-12-02T11:40:00.00100000001Z'), null)).toBe(
      'After the stated time limit',
    );
    expect(compareAppealDeadline(first, time('2026-12-02T11:40:00.00012340000Z'), null)).toBe(
      'Within the stated time limit',
    );
  });
  it('keeps overlapping error bounds at a padded personal notice deadline under review', () => {
    const rule = { ...fixed, trigger: 'PERSONAL_NOTICE', fixedAt: null, durationSeconds: '60' } as const;
    const service = time('2026-12-02T11:39:00.00100000000Z', '1');
    expect(compareAppealDeadline(rule, time('2026-12-02T11:40:00.002Z'), service)).toBe(
      'Official time review required',
    );
    expect(compareAppealDeadline(rule, time('2026-12-02T11:40:00.00200000001Z'), service)).toBe(
      'After the stated time limit',
    );
  });
  it('uses the adopted boundary at and on each side of a fixed deadline', () => {
    expect(compareAppealDeadline(fixed, time(cutoff), null)).toBe('Within the stated time limit');
    expect(compareAppealDeadline({ ...fixed, boundary: 'EXCLUSIVE' }, time(cutoff), null)).toBe(
      'After the stated time limit',
    );
    expect(compareAppealDeadline(fixed, time('2026-12-02T11:40:00.120000001Z'), null)).toBe(
      'After the stated time limit',
    );
    expect(compareAppealDeadline(fixed, time('2026-12-02T11:40:00.119999999Z'), null)).toBe(
      'Within the stated time limit',
    );
  });
  it('compares the full error range of both the notice and the appeal', () => {
    const rule = { ...fixed, trigger: 'PERSONAL_NOTICE', fixedAt: null, durationSeconds: '60' } as const;
    const service = time('2026-12-02T11:39:00.120Z', '10');
    expect(compareAppealDeadline(rule, time(cutoff, '10'), service)).toBe('Official time review required');
    expect(compareAppealDeadline(rule, time('2026-12-02T11:40:00.099Z', '10'), service)).toBe(
      'Within the stated time limit',
    );
    expect(compareAppealDeadline(rule, time('2026-12-02T11:40:00.141Z', '10'), service)).toBe(
      'After the stated time limit',
    );
    expect(compareAppealDeadline(rule, time(cutoff), null)).toBe('Official time review required');
  });
  it('leaves absent evidence, unknown precision and discretionary boundaries to the official', () => {
    expect(compareAppealDeadline(fixed, time(cutoff, null), null)).toBe('Official time review required');
    expect(compareAppealDeadline(fixed, { ...time(cutoff), basis: 'UNKNOWN' }, null)).toBe(
      'Official time review required',
    );
    expect(compareAppealDeadline(fixed, { ...time(cutoff), occurredAt: null }, null)).toBe(
      'Official time review required',
    );
    expect(compareAppealDeadline({ ...fixed, boundary: 'OFFICIAL_REVIEW' }, time(cutoff), null)).toBe(
      'Official time review required',
    );
  });
});
