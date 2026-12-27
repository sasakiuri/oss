// SPDX-License-Identifier: Apache-2.0
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';
import { ScoreSheet } from './components/ScoreSheet';
import { PrintPreview } from './components/PrintPreview';
import { FinalResultSheet } from './components/FinalResultSheet';
import { useScoreSheetPrint } from './useScoreSheetPrint';

interface Props {
  config: BoardWindowConfig;
}

export function ScoreSheetPrintScreen({ config }: Props) {
  const { scoreSheets, finalResults, loading, error } = useScoreSheetPrint(config);

  return (
    <PrintPreview loading={loading} error={error}>
      {finalResults ? (
        <FinalResultSheet
          championship={{
            name: config.championshipName ?? '',
            date: new Date().toLocaleDateString('en-US'),
            venue: config.venue ?? '',
          }}
          event={{
            name: config.eventName ?? '',
            eventType: config.eventType ?? '',
          }}
          results={finalResults}
        />
      ) : (
        scoreSheets.map((sheet) => <ScoreSheet key={sheet.laneId} data={sheet} />)
      )}
    </PrintPreview>
  );
}
