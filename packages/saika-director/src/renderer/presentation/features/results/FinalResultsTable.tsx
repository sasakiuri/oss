import type { FinalRankedResultDto } from '@/shared/ipc/contracts';

import { formatScoreAdjustment } from '../shared/scoring/scoreFormatting';

import { medalRankClass, ScoringDecisionsCell } from './ResultTableParts';

/**
 * The individual Final places with their stage totals, adjustment and remarks. `onOpenDecisions` adds the
 * operator's Decisions column.
 */
export function FinalResultsTable({
  results,
  onOpenDecisions,
}: {
  results: FinalRankedResultDto[];
  onOpenDecisions?: (result: FinalRankedResultDto) => void;
}) {
  return (
    <div className="overflow-auto border border-vscode-border rounded">
      <table className="w-full text-vscode-text">
        <thead className="bg-vscode-sidebar text-base text-vscode-text">
          <tr className="border-b border-vscode-border">
            <th className="px-2 py-1.5 text-center w-12">Rank</th>
            <th className="px-2 py-1.5 text-left">Athlete</th>
            <th className="px-2 py-1.5 text-left">Affiliation</th>
            <th className="px-2 py-1.5 text-right w-16">Stage1</th>
            <th className="px-2 py-1.5 text-right w-16">Stage2</th>
            <th className="px-2 py-1.5 text-right w-16">Total</th>
            <th className="px-2 py-1.5 text-right w-20">Adjustment</th>
            <th className="px-2 py-1.5 text-left min-w-40">Remarks</th>
            {onOpenDecisions && <th className="px-2 py-1.5 text-center w-24">Decisions</th>}
          </tr>
        </thead>
        <tbody className="text-vscode-text">
          {results.map((result) => (
            <tr key={result.id} className="border-b border-vscode-border hover:bg-vscode-highlight transition-colors">
              <td className="px-2 py-1.5 text-center text-base">
                <span className={medalRankClass(result.rank)}>{result.classificationCode ?? result.rank}</span>
              </td>
              <td className="px-2 py-1.5 text-base">{result.playerName}</td>
              <td className="px-2 py-1.5 text-base text-vscode-dimmed">{result.affiliation}</td>
              <td className="px-2 py-1.5 text-right text-base tabular-nums">{result.stage1Total.toFixed(1)}</td>
              <td className="px-2 py-1.5 text-right text-base tabular-nums">{result.stage2Total.toFixed(1)}</td>
              <td className="px-2 py-1.5 text-right text-base font-bold tabular-nums">
                {result.classificationCode ? '—' : result.totalScore.toFixed(1)}
              </td>
              <td className="px-2 py-1.5 text-right text-base tabular-nums text-vscode-dimmed">
                {formatScoreAdjustment(result.scoreAdjustment)}
              </td>
              <td className="px-2 py-1.5 text-left text-xs text-vscode-dimmed">
                {result.eliminatedAtShot !== undefined && (
                  <span className="block">Eliminated after shot {result.eliminatedAtShot}</span>
                )}
                {result.remarks || (!result.eliminatedAtShot ? '—' : null)}
                {result.projectionIssues.length > 0 && (
                  <span className="block text-vscode-error">{result.projectionIssues.join(' · ')}</span>
                )}
                {result.placementReviewRequired && (
                  <span className="block text-vscode-warning">Placement review required</span>
                )}
              </td>
              {onOpenDecisions && (
                <ScoringDecisionsCell
                  playerName={result.playerName}
                  decisionCount={result.decisionCount}
                  onOpen={() => onOpenDecisions(result)}
                />
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
