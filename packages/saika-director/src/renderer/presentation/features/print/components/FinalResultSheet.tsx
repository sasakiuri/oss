import { finalLayout, type FinalResultData } from '../finalResultRows';
import { FinalResultSheetHeader } from './FinalResultSheetHeader';
import { FinalResultSheetRow } from './FinalResultSheetRow';
import { FinalResultSheetShootoff } from './FinalResultSheetShootoff';

interface FinalResultSheetProps {
  championship: {
    name: string;
    date: string;
    venue: string;
  };
  event: {
    name: string;
    eventType: string;
  };
  results: FinalResultData[];
  shootoffs?: ShootoffData[];
}

export interface ShootoffData {
  contestedRank: number;
  participants: Array<{
    playerName: string;
    scores: number[];
    result: 'winner' | 'loser';
  }>;
}

export function FinalResultSheet({ championship, event, results, shootoffs }: FinalResultSheetProps) {
  const layout = finalLayout(event.eventType);
  const sortedResults = [...results].sort(compareFinalResultRows);

  return (
    <div className="final-result-sheet">
      <FinalResultSheetHeader
        championshipName={championship.name}
        eventName={event.name}
        formattedDate={championship.date}
        venue={championship.venue}
      />

      <table className="final-result-table final-result-table-multirow">
        <thead>
          <tr className="header-row-1">
            <th className="col-rank" rowSpan={2}>
              Rank
            </th>
            <th className="col-name" rowSpan={2}>
              Name
            </th>
            <th className="col-affiliation" rowSpan={2}>
              Affiliation
            </th>
            <th className="col-stage1" colSpan={layout.firstStageColumns}>
              1st Stage
            </th>
            <th className="col-stage2" colSpan={layout.columns.length - layout.firstStageColumns}>
              2nd Stage - Elimination
            </th>
            <th className="col-total" rowSpan={2}>
              Total
            </th>
            <th className="col-remarks" rowSpan={2}>
              Remarks
            </th>
          </tr>
          <tr className="header-row-2">
            {layout.columns.map(({ stage, lastShot }) => (
              <th className={stage === 1 ? 'col-stage1-sub' : 'col-stage2-cumulative'} key={lastShot}>
                {lastShot}
              </th>
            ))}
          </tr>
        </thead>
        {layout.paired ? (
          <tbody>
            {sortedResults.map((result) => (
              <FinalResultSheetRow key={result.firingPointNumber} result={result} layout={layout} />
            ))}
          </tbody>
        ) : (
          sortedResults.map((result) => (
            <tbody className="break-inside-avoid" key={result.firingPointNumber}>
              <FinalResultSheetRow result={result} layout={layout} />
            </tbody>
          ))
        )}
      </table>

      {shootoffs && shootoffs.length > 0 && <FinalResultSheetShootoff shootoffs={shootoffs} />}

      <div className="final-result-footer">
        <div className="footer-legend">
          <span>E## = Eliminated at shot ##</span>
          <span> · * = Placement review required</span>
        </div>
      </div>
    </div>
  );
}

function compareFinalResultRows(left: FinalResultData, right: FinalResultData): number {
  const leftClassified = left.classificationCode !== undefined && left.classificationCode !== null;
  const rightClassified = right.classificationCode !== undefined && right.classificationCode !== null;
  if (leftClassified !== rightClassified) return leftClassified ? 1 : -1;
  return left.rank - right.rank || left.firingPointNumber - right.firingPointNumber;
}
