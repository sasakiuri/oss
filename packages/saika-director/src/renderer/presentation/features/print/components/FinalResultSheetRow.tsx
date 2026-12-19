import { getSeriesIndexForShot } from '@/shared/competitionTypes';
import { type FinalLayout, type FinalResultData } from '../finalResultRows';
import { formatScore, formatScoreAdjustment } from '../../shared/scoring';
import { classificationSuppressesScore, formatClassificationCode } from '../policies/resultListDisplayPolicy';

interface FinalResultSheetRowProps {
  result: FinalResultData;
  layout: FinalLayout;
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

export function FinalResultSheetRow({ result, layout }: FinalResultSheetRowProps) {
  const isEliminated = result.eliminatedAtShot !== undefined;
  const classification = result.classificationCode ?? null;
  const suppressScores = classificationSuppressesScore(classification);

  const shots = [...result.stage1Shots, ...result.stage2Shots];
  const remarks = [
    result.remarks,
    result.scoreAdjustment ? `Adjustment ${formatScoreAdjustment(result.scoreAdjustment, '-')}` : '',
    result.placementReviewRequired ? '* Placement review required' : '',
  ]
    .filter(Boolean)
    .join('; ');

  const afterElimination = (shot: number) => result.eliminatedAtShot !== undefined && shot > result.eliminatedAtShot;
  const stageBoundary = layout.columns[layout.firstStageColumns - 1]!.lastShot;
  let cumulative = 0;
  const cumulatives = layout.columns.map(({ stage, offset, lastShot }, index) => {
    if (stage === 2 && afterElimination(lastShot)) return null;
    if (!layout.paired && shots.length <= offset && result.seriesScores?.[index] === undefined) return null;
    if (layout.paired && stage === 2) {
      if (index === layout.firstStageColumns) cumulative = result.stage1Total;
      cumulative += pairScore(result, offset - stageBoundary, lastShot, index);
    } else if (layout.paired && index === 1) {
      cumulative = result.seriesScores?.slice(0, 2).reduce((sum, value) => sum + value, 0) ?? result.stage1Total;
    } else {
      const source = layout.paired ? result.stage1Shots : shots;
      cumulative +=
        result.seriesScores?.[index] ?? source.slice(offset, lastShot).reduce((sum, score) => sum + score, 0);
    }
    return cumulative;
  });

  const rows: React.JSX.Element[] = [];

  rows.push(
    <tr
      key={`${result.firingPointNumber}-cumulative`}
      className={`result-row result-row-cumulative ${isEliminated ? 'eliminated' : ''}`}
    >
      <td className="col-rank" rowSpan={layout.rows + 1}>
        {classification ? formatClassificationCode(classification) : result.rank}
      </td>

      <td className="col-name" rowSpan={layout.rows + 1}>
        {result.playerName}
      </td>

      <td className="col-affiliation" rowSpan={layout.rows + 1}>
        {result.affiliation}
      </td>

      {layout.columns.map(({ stage, lastShot }, index) => {
        const value = cumulatives[index];
        return (
          <td
            key={lastShot}
            className={
              stage === 1
                ? 'col-stage1-cumulative cumulative-cell'
                : `col-stage2-cumulative cumulative-cell ${value === null ? 'after-elimination' : ''}`
            }
          >
            {!suppressScores && value != null ? formatScore(value) : '—'}
          </td>
        );
      })}
      <td className="col-total" rowSpan={layout.rows + 1}>
        {suppressScores ? '—' : formatScore(result.totalScore)}
      </td>

      <td className="col-remarks" rowSpan={layout.rows + 1}>
        {remarks || (isEliminated ? `E${result.eliminatedAtShot}` : '')}
      </td>
    </tr>,
  );

  for (let shotRow = 0; shotRow < layout.rows; shotRow++) {
    rows.push(
      <tr
        key={`${result.firingPointNumber}-shot-${shotRow}`}
        className={`result-row result-row-shot ${isEliminated ? 'eliminated' : ''}`}
      >
        {layout.columns.map(({ stage, offset, shots: count, lastShot }) => {
          const past = stage === 2 && afterElimination(offset + shotRow + 1);
          const score = layout.paired
            ? stage === 1
              ? result.stage1Shots[offset + shotRow]
              : result.stage2Shots[offset - stageBoundary + shotRow]
            : shots[offset + shotRow];
          return (
            <td
              key={lastShot}
              className={
                stage === 1
                  ? 'col-stage1-shot shot-cell'
                  : `col-stage2-shot shot-cell ${past ? 'after-elimination' : ''}`
              }
            >
              {shotRow >= count ? '\u00a0' : suppressScores || past ? '—' : formatScore(score)}
            </td>
          );
        })}
      </tr>,
    );
  }

  return <>{rows}</>;
}
