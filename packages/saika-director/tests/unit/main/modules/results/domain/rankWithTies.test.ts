import { describe, expect, it } from 'vitest';

import { rankWithTies, type TieRankingRule } from '@/main/modules/results/domain/rankWithTies';

interface Entry {
  readonly name: string;
  readonly total: number;
  /** Tie-break value; null when the evidence is missing. */
  readonly innerTens: number | null;
}

const rule: TieRankingRule<Entry> = {
  score: (entry) => entry.total,
  compare: (left, right) => right.total - left.total || (right.innerTens ?? 0) - (left.innerTens ?? 0),
  displayOrder: (left, right) => left.name.localeCompare(right.name),
  comparisonIssues: (left, right) =>
    left.innerTens === null || right.innerTens === null ? [`${left.name}/${right.name} lack inner tens`] : [],
};

describe('rankWithTies', () => {
  it('ranks decided groups with shared places and starts each score group after the previous one', () => {
    const ranked = rankWithTies(
      [
        { name: 'Cole', total: 590, innerTens: 20 },
        { name: 'Ames', total: 600, innerTens: 30 },
        { name: 'Dunn', total: 590, innerTens: 25 },
        { name: 'Bell', total: 590, innerTens: 25 },
      ],
      rule,
    );
    expect(ranked.map(({ item, rank, issues }) => [item.name, rank, issues])).toEqual([
      ['Ames', 1, []],
      ['Bell', 2, []],
      ['Dunn', 2, []],
      ['Cole', 4, []],
    ]);
  });

  it('keeps a whole score group at its first rank in display order when a pair lacks evidence', () => {
    const ranked = rankWithTies(
      [
        { name: 'Cole', total: 590, innerTens: 20 },
        { name: 'Bell', total: 590, innerTens: null },
        { name: 'Ames', total: 590, innerTens: 25 },
        { name: 'Dunn', total: 580, innerTens: 10 },
      ],
      rule,
    );
    expect(ranked.map(({ item, rank }) => [item.name, rank])).toEqual([
      ['Ames', 1],
      ['Bell', 1],
      ['Cole', 1],
      ['Dunn', 4],
    ]);
    expect(ranked[0]!.issues).toEqual(['Cole/Bell lack inner tens', 'Bell/Ames lack inner tens']);
    expect(ranked[3]!.issues).toEqual([]);
  });
});
