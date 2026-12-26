// SPDX-License-Identifier: Apache-2.0
import type { PublicationRow } from '@/shared/ipc/contracts/resultPublication.contract';

const columns = {
  playerName: 'Name',
  affiliation: 'Affiliation',
  rank: 'Rank',
  entryStatus: 'Entry',
  totalScore: 'Total',
  classificationCode: 'Classification',
} as const;

function displayValue(row: PublicationRow, column: keyof typeof columns): string | number {
  if (column === 'rank' && row.rank === 0) return 'Unranked';
  return row[column] ?? '—';
}

export function PublicationRowChanges({
  draft,
  published,
  current = false,
}: {
  current?: boolean;
  draft: PublicationRow[];
  published: PublicationRow[] | null;
}) {
  if (!published) return <p>The journal has no saved result rows for this posting.</p>;
  const before = new Map(draft.map((row) => [row.resultId, row]));
  const after = new Map(published.map((row) => [row.resultId, row]));
  const differences = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const oldRow = before.get(id);
    const newRow = after.get(id);
    if (!oldRow || !newRow) {
      differences.push(
        <li key={id}>
          {(oldRow ?? newRow)!.playerName} ·{' '}
          {newRow ? 'Only in published list' : current ? 'Only in current list' : 'Only in your list'}
        </li>,
      );
      continue;
    }
    for (const key of Object.keys(columns) as (keyof typeof columns)[]) {
      if (oldRow[key] === newRow[key]) continue;
      differences.push(
        <li key={id + key}>
          {oldRow.playerName} · {columns[key]} · {displayValue(oldRow, key)} → {displayValue(newRow, key)}
        </li>,
      );
    }
  }
  if (!differences.length) return <p>The displayed result rows match.</p>;
  return (
    <div>
      <h4 className="font-semibold">{current ? 'Current result rows' : 'Your result rows'} → published rows</h4>
      <ul className="list-disc pl-5">{differences}</ul>
    </div>
  );
}
