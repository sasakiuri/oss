import { useCallback } from 'react';
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';
import { ScoreSheet } from './components/ScoreSheet';
import { FinalResultSheet } from './components/FinalResultSheet';
import { useScoreSheetPrint } from './useScoreSheetPrint';

interface Props {
  config: BoardWindowConfig;
}

export function ScoreSheetPrintScreen({ config }: Props) {
  const { scoreSheets, finalResults, loading, error } = useScoreSheetPrint(config);

  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  const handleClose = useCallback(() => {
    window.close();
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center">
        <div className="text-gray-500 text-lg">Loading...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-white flex flex-col items-center justify-center">
        <div className="text-red-500 text-lg mb-4">{error}</div>
        <button
          onClick={handleClose}
          className="px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded transition-colors"
        >
          Close
        </button>
      </div>
    );
  }

  return (
    <div className="print-container">
      <div className="print-preview-controls no-print">
        <button
          onClick={handlePrint}
          className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
        >
          Print
        </button>
        <button
          onClick={handleClose}
          className="px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded transition-colors"
        >
          Close
        </button>
      </div>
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
    </div>
  );
}
