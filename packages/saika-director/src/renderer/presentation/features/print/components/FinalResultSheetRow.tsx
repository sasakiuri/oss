import { getSeriesIndexForShot } from '@/shared/competitionTypes';
import { FINAL_PAIRS, type FinalResultData } from '../finalResultRows';
import { formatScore, formatScoreAdjustment, calculateStage1Series } from '../../shared/scoring';
import { classificationSuppressesScore, formatClassificationCode } from '../policies/resultListDisplayPolicy';

const MAX_SHOT_ROWS = 5;

interface FinalResultSheetRowProps {
  result: FinalResultData;
}

// A printed pair can be one two-shot series or two independently adjusted single-shot series.
function pairScore(result: FinalResultData, offset: number, lastShot: number, seriesIndex: number) {
  const { seriesShotCounts: counts, seriesScores: scores, stage2Shots: shots } = result;
  const first = counts ? getSeriesIndexForShot(counts, lastShot - 2) : seriesIndex;
  const second = counts ? getSeriesIndexForShot(counts, lastShot - 1) : seriesIndex;
  if (first !== null && scores?.[first] !== undefined) {
    if (second !== null && second !== first) return scores[first] + (scores[second] ?? shots[offset + 1] ?? 0);
    return scores[first];
  }
  return (shots[offset] ?? 0) + (shots[offset + 1] ?? 0);
}

export function FinalResultSheetRow({ result }: FinalResultSheetRowProps) {
  const isEliminated = result.eliminatedAtShot !== undefined;
  const classification = result.classificationCode ?? null;
  const suppressScores = classificationSuppressesScore(classification);

  const { first5: stage1First5, second5: stage1Second5 } = calculateStage1Series(result.stage1Shots);

  const stage1_5shots = result.seriesScores?.[0] ?? stage1First5.reduce((sum, s) => sum + s, 0);
  const stage1_10shots = result.seriesScores?.slice(0, 2).reduce((sum, score) => sum + score, 0) ?? result.stage1Total;
  const remarks = [
    result.remarks,
    result.scoreAdjustment ? `Adjustment ${formatScoreAdjustment(result.scoreAdjustment, '-')}` : '',
    result.placementReviewRequired ? '* Placement review required' : '',
  ]
    .filter(Boolean)
    .join('; ');

  const afterElimination = (shot: number) => result.eliminatedAtShot !== undefined && shot > result.eliminatedAtShot;
  let cumulative = result.stage1Total;
  const cumulatives = FINAL_PAIRS.map(({ offset, lastShot, seriesIndex }) => {
    if (afterElimination(lastShot)) return null;
    cumulative += pairScore(result, offset, lastShot, seriesIndex);
    return cumulative;
  });

  const rows: React.JSX.Element[] = [];

  rows.push(
    <tr
      key={`${result.firingPointNumber}-cumulative`}
      className={`result-row result-row-cumulative ${isEliminated ? 'eliminated' : ''}`}
    >
      <td className="col-rank" rowSpan={MAX_SHOT_ROWS + 1}>
        {classification ? formatClassificationCode(classification) : result.rank}
      </td>

      <td className="col-name" rowSpan={MAX_SHOT_ROWS + 1}>
        {result.playerName}
      </td>

      <td className="col-affiliation" rowSpan={MAX_SHOT_ROWS + 1}>
        {result.affiliation}
      </td>

      <td className="col-stage1-cumulative cumulative-cell">{suppressScores ? '—' : formatScore(stage1_5shots)}</td>

      <td className="col-stage1-cumulative cumulative-cell">{suppressScores ? '—' : formatScore(stage1_10shots)}</td>

      {cumulatives.map((value, idx) => (
        <td key={idx} className={`col-stage2-cumulative cumulative-cell ${value === null ? 'after-elimination' : ''}`}>
          {!suppressScores && value !== null ? formatScore(value) : '—'}
        </td>
      ))}
      <td className="col-total" rowSpan={MAX_SHOT_ROWS + 1}>
        {suppressScores ? '—' : formatScore(result.totalScore)}
      </td>

      <td className="col-remarks" rowSpan={MAX_SHOT_ROWS + 1}>
        {remarks || (isEliminated ? `E${result.eliminatedAtShot}` : '')}
      </td>
    </tr>,
  );

  for (let shotRow = 0; shotRow < MAX_SHOT_ROWS; shotRow++) {
    const stage1Shot1 = stage1First5[shotRow];
    const stage1Shot2 = stage1Second5[shotRow];

    rows.push(
      <tr
        key={`${result.firingPointNumber}-shot-${shotRow}`}
        className={`result-row result-row-shot ${isEliminated ? 'eliminated' : ''}`}
      >
        <td className="col-stage1-shot shot-cell">{suppressScores ? '—' : formatScore(stage1Shot1)}</td>

        <td className="col-stage1-shot shot-cell">{suppressScores ? '—' : formatScore(stage1Shot2)}</td>

        {FINAL_PAIRS.map(({ offset, lastShot }) => {
          const past = afterElimination(lastShot - 1 + shotRow);
          return (
            <td key={lastShot} className={`col-stage2-shot shot-cell ${past ? 'after-elimination' : ''}`}>
              {shotRow >= 2
                ? '\u00a0'
                : suppressScores || past
                  ? '—'
                  : formatScore(result.stage2Shots[offset + shotRow])}
            </td>
          );
        })}
      </tr>,
    );
  }

  return <>{rows}</>;
}
