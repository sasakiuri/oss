// SPDX-License-Identifier: Apache-2.0
import type { VistaDefinition, VistaParticipant } from '@sasakiuri/saika-protocol/Vista';
import { memo } from 'react';

import { scoreText } from '../viewModel';

const stripSize = 10;
const scoreFields = ['id', 'sequence', 'score', 'recorded', 'corrected'] as const;
type ScoreStripProps = {
  definition: Pick<VistaDefinition, 'scoring'>;
  shots: readonly Pick<VistaParticipant['shots'][number], (typeof scoreFields)[number]>[];
};

// IPC replaces the entire history, including scores that are unchanged or no longer visible.
function sameRecentScores(previous: ScoreStripProps, next: ScoreStripProps): boolean {
  if (previous.definition.scoring !== next.definition.scoring || previous.shots.length !== next.shots.length)
    return false;
  if (previous.shots === next.shots) return true;
  const start = Math.max(0, next.shots.length - stripSize);
  for (let i = next.shots.length - 1; i >= start; i--) {
    const a = previous.shots[i]!;
    const b = next.shots[i]!;
    for (const key of scoreFields) if (a[key] !== b[key]) return false;
  }
  return true;
}

export const RecentScores = memo(function RecentScores({ definition, shots }: ScoreStripProps) {
  return (
    <div className="shot-strip" aria-label="Recent scores">
      {shots.slice(-stripSize).map((s) => (
        <span
          key={s.id}
          className={`${s.corrected ? 'corrected' : ''} ${!s.recorded ? 'unrecorded' : ''}`}
          title={`Shot ${s.sequence}${s.corrected ? ' · corrected' : ''}${!s.recorded ? ' · not recorded' : ''}`}
        >
          <small>{s.sequence}</small>
          {scoreText(s.score, definition)}
        </span>
      ))}
    </div>
  );
}, sameRecentScores);
