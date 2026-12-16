import type { RankedResultDto } from '@/shared/ipc/contracts';
import { classificationSuppressesScore } from '@/shared/utils/resultClassification';

import { formatScoreAdjustment } from '../shared/scoring/scoreFormatting';

import { medalRankClass, ScoringDecisionsCell } from './resultTableParts';

/**
 * The qualification results with their series scores, adjustment, remarks and status. `onOpenDecisions` adds the
 * operator's Decisions column.
 */
export function QualificationResultsTable({
  results,
  seriesCount,
  onOpenDecisions,
}: {
  results: RankedResultDto[];
  seriesCount: number;
  onOpenDecisions?: (result: RankedResultDto) => void;
}) {
  return (
    <div className="overflow-auto border border-vscode-border rounded">
      <table className="w-full text-vscode-text">
        <thead className="bg-vscode-sidebar text-base text-vscode-text">
          <tr className="border-b border-vscode-border">
            <th className="px-2 py-1.5 text-center w-12">Rank</th>
            <th className="px-2 py-1.5 text-left">Athlete</th>
            <th className="px-2 py-1.5 text-left">Affiliation</th>
            {Array.from({ length: seriesCount }, (_, i) => (
              <th key={i} className="px-2 py-1.5 text-right w-12">
                S{i + 1}
              </th>
            ))}
            <th className="px-2 py-1.5 text-right w-16">Total</th>
            <th className="px-2 py-1.5 text-right w-20">Adjustment</th>
            <th className="px-2 py-1.5 text-left min-w-36">Remarks</th>
            <th className="px-2 py-1.5 text-center w-20">Status</th>
            {onOpenDecisions && <th className="px-2 py-1.5 text-center w-24">Decisions</th>}
          </tr>
        </thead>
        <tbody className="text-vscode-text">
          {results.map((result) => (
            <tr key={result.id} className="border-b border-vscode-border hover:bg-vscode-highlight transition-colors">
              <td className="px-2 py-1.5 text-center text-base">
                <span className={medalRankClass(result.rank)}>
                  {result.classificationCode ?? (result.entryStatus === 'COMPETING' ? result.rank : result.entryStatus)}
                </span>
              </td>
              <td className="px-2 py-1.5 text-base">{result.playerName}</td>
              <td className="px-2 py-1.5 text-base text-vscode-dimmed">{result.affiliation}</td>
              {Array.from({ length: seriesCount }, (_, idx) => {
                const score = result.seriesScores[idx];
                return (
                  <td key={idx} className="px-2 py-1.5 text-right text-base tabular-nums">
                    {classificationSuppressesScore(result.classificationCode ?? result.entryStatus)
                      ? '—'
                      : score !== undefined && score > 0
                        ? score
                        : '-'}
                  </td>
                );
              })}
              <td className="px-2 py-1.5 text-right text-base font-bold tabular-nums">
                {classificationSuppressesScore(result.classificationCode ?? result.entryStatus)
                  ? '—'
                  : result.totalScore.toFixed(1)}
              </td>
              <td className="px-2 py-1.5 text-right text-base tabular-nums text-vscode-dimmed">
                {formatScoreAdjustment(result.scoreAdjustment)}
              </td>
              <td className="px-2 py-1.5 text-left text-xs text-vscode-dimmed">
                {result.remarks.length > 0 ? result.remarks.join('; ') : '—'}
                {result.projectionIssues.length > 0 && (
                  <span className="block text-vscode-error">Projection needs review</span>
                )}
              </td>
              <td className="px-2 py-1.5 text-center">
                {result.status === 'published' && (
                  <span className="inline-block text-xs font-medium text-blue-300">Published</span>
                )}
                {result.status === 'confirmed' && (
                  <span className="inline-block text-xs font-medium text-vscode-success">Confirmed</span>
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
