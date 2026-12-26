// SPDX-License-Identifier: Apache-2.0

/** A score placed in a series of a competition stage. */
export interface PlacedScore {
  score: number;
  stageIndex: number;
  seriesIndex: number;
}

/** The total of one competition series. */
export interface CompetitionSeriesTotal {
  stageIndex: number;
  seriesIndex: number;
  total: number;
}

/**
 * Adds the scores of each competition series, keyed by stage and series as the shots were placed, in the order
 * each series' first score appears. The scores keep their unit (tenths or whole values).
 */
export function competitionSeriesTotals(scores: Iterable<PlacedScore>): CompetitionSeriesTotal[] {
  const totals = new Map<string, CompetitionSeriesTotal>();
  for (const { score, stageIndex, seriesIndex } of scores) {
    const key = `${stageIndex}:${seriesIndex}`;
    const entry = totals.get(key) ?? { stageIndex, seriesIndex, total: 0 };
    entry.total += score;
    totals.set(key, entry);
  }
  return [...totals.values()];
}
