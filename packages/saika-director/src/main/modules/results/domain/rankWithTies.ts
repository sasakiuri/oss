/** How one ranking orders its items; ranking groups items by equal score first. */
export interface TieRankingRule<T> {
  score(item: T): number;
  /** Negative when `left` ranks higher; zero when the tie-break rules cannot separate them. */
  compare(left: T, right: T): number;
  /** Orders items the rules leave equal, and every item of an uncertain group. */
  displayOrder(left: T, right: T): number;
  /** Missing tie-break evidence between two items of the same score. */
  comparisonIssues(left: T, right: T): readonly string[];
}

export interface RankedWithTies<T> {
  readonly item: T;
  readonly rank: number;
  /** The issues of the item's score group; a group with issues shares its first rank in display order. */
  readonly issues: readonly string[];
}

/**
 * Standard competition ranking inside groups of equal score, highest score first. A group in which any pair
 * lacks tie-break evidence stays uncertain as a whole, which also keeps the sort comparator transitive.
 */
export function rankWithTies<T>(items: readonly T[], rule: TieRankingRule<T>): RankedWithTies<T>[] {
  const groups = new Map<number, T[]>();
  for (const item of items) {
    const group = groups.get(rule.score(item)) ?? [];
    group.push(item);
    groups.set(rule.score(item), group);
  }
  let offset = 0;
  return [...groups.entries()]
    .sort(([left], [right]) => right - left)
    .flatMap(([, group]) => {
      const issues = new Set<string>();
      for (let left = 0; left < group.length; left++) {
        for (let right = left + 1; right < group.length; right++) {
          for (const issue of rule.comparisonIssues(group[left]!, group[right]!)) issues.add(issue);
        }
      }
      const first = offset + 1;
      const ranked = issues.size
        ? [...group].sort(rule.displayOrder).map((item) => ({ item, rank: first }))
        : decidedRanks(group, rule, first);
      offset += group.length;
      return ranked.map((value) => ({ ...value, issues: [...issues] }));
    });
}

function decidedRanks<T>(group: readonly T[], rule: TieRankingRule<T>, first: number): { item: T; rank: number }[] {
  const ordered = [...group].sort((left, right) => rule.compare(left, right) || rule.displayOrder(left, right));
  let rank = first;
  return ordered.map((item, index) => {
    if (index > 0 && rule.compare(item, ordered[index - 1]!) !== 0) rank = first + index;
    return { item, rank };
  });
}
