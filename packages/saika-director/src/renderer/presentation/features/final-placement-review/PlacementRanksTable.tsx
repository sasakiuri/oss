// SPDX-License-Identifier: Apache-2.0
import type { FinalPlacementReviewStatusDto } from '@/shared/ipc/contracts';

import { fullWidthInputClass } from '../shared/common/formClasses';
import { formatScoreAdjustment } from '../shared/scoring/scoreFormatting';
import type { PlacementRanks } from './placementRanks';

/** The Final results with their source ranks and the reviewed rank of each result without a classification. */
export function PlacementRanksTable({
  results,
  ranks,
  onRankChange,
}: {
  results: FinalPlacementReviewStatusDto['results'];
  ranks: PlacementRanks;
  onRankChange: (participantId: string, rank: string) => void;
}) {
  return (
    <div className="overflow-auto border border-vscode-border">
      <table className="w-full text-[13px] text-vscode-text">
        <thead className="bg-vscode-sidebar text-xs">
          <tr>
            <th className="px-2 py-1.5 text-left">Athlete</th>
            <th className="px-2 py-1.5 text-right">Score</th>
            <th className="px-2 py-1.5 text-center">Source</th>
            <th className="px-2 py-1.5 text-center">Reviewed rank</th>
          </tr>
        </thead>
        <tbody>
          {results.map((result) => (
            <tr key={result.id} className="border-t border-vscode-border">
              <td className="px-2 py-1.5">
                {result.playerName}
                {result.scoreAdjustment !== 0 && (
                  <span className="ml-2 text-xs text-vscode-warning">
                    {formatScoreAdjustment(result.scoreAdjustment)}
                  </span>
                )}
              </td>
              <td className="px-2 py-1.5 text-right tabular-nums">
                {result.classificationCode ?? result.totalScore.toFixed(1)}
              </td>
              <td className="px-2 py-1.5 text-center tabular-nums">{result.sourceRank}</td>
              <td className="px-2 py-1.5 text-center">
                {result.classificationCode ? (
                  <span className="text-vscode-error">{result.classificationCode}</span>
                ) : (
                  <input
                    aria-label={`Reviewed rank for ${result.playerName}`}
                    className={`${fullWidthInputClass} mx-auto w-20 text-center tabular-nums`}
                    type="number"
                    min="1"
                    required
                    value={ranks[result.participantId] ?? ''}
                    onChange={(event) => onRankChange(result.participantId, event.target.value)}
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
