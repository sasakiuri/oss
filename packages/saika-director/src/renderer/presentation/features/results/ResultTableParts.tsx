import { Scale } from 'lucide-react';

import { Button } from '../shared/common/Button';

/** The rank colour of a medal place; other places keep the table text colour. */
export function medalRankClass(rank: number): string {
  if (rank === 1) return 'text-yellow-400 font-bold';
  if (rank === 2) return 'text-gray-300 font-bold';
  if (rank === 3) return 'text-amber-600 font-bold';
  return '';
}

/** The operator's button to the scoring decisions of one result, with their count. */
export function ScoringDecisionsCell({
  playerName,
  decisionCount,
  onOpen,
}: {
  playerName: string;
  decisionCount: number;
  onOpen: () => void;
}) {
  return (
    <td className="px-2 py-1.5 text-center">
      <Button size="sm" variant="secondary" onClick={onOpen} aria-label={`Scoring decisions for ${playerName}`}>
        <Scale size={13} aria-hidden="true" />
        {decisionCount}
      </Button>
    </td>
  );
}
