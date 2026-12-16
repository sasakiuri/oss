import { useCallback } from 'react';
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';
import type { FinalRankedResultDto } from '@/shared/ipc/contracts';
import { ResultsListSheet } from './components/ResultsListSheet';
import { FinalResultSheet } from './components/FinalResultSheet';
import type { FinalResultData } from './finalResultRows';
import { useResultsListPrint } from './useResultsListPrint';

interface Props {
  config: BoardWindowConfig;
}

function toFinalResultData(results: FinalRankedResultDto[]): FinalResultData[] {
  return results.map((r) => ({
    rank: r.rank,
    firingPointNumber: r.firingPointNumber,
    playerName: r.playerName,
    affiliation: r.affiliation,
    stage1Shots: r.stage1Shots,
    stage1Total: r.stage1Total,
    stage2Shots: r.stage2Shots,
    stage2Total: r.stage2Total,
    seriesScores: r.seriesScores,
    seriesShotCounts: r.seriesShotCounts,
    totalScore: r.totalScore,
    scoreAdjustment: r.scoreAdjustment,
    classificationCode: r.classificationCode,
    placementReviewRequired: r.placementReviewRequired,
    eliminatedAtShot: r.eliminatedAtShot,
    remarks: r.remarks,
  }));
}

export function ResultsListPrintScreen({ config }: Props) {
  const eventId = config.eventId;
  const eventName = config.eventName ?? 'Results List';
  const relayNumber = config.relayNumber;
  const round = config.round ?? 'Qualification';
  const eventType = config.eventType ?? '';

  const isFinal = round === 'Final';

  const { qualificationResults, finalResults, participants, displayPolicy, certification, rulePackId, loading, error } =
    useResultsListPrint({ eventId, relayNumber, isFinal, eventType });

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

  const hasResults = isFinal
    ? finalResults.length > 0
    : qualificationResults.length > 0 || participants.some((participant) => participant.entryStatus !== 'COMPETING');

  if (!hasResults) {
    return (
      <div className="min-h-screen bg-white flex flex-col items-center justify-center">
        <div className="text-gray-500 text-lg mb-4">No result data</div>
        <button
          onClick={handleClose}
          className="px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded transition-colors"
        >
          Close
        </button>
      </div>
    );
  }

  const formattedDate = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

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
      {isFinal ? (
        <FinalResultSheet
          championship={{
            name: config.championshipName || '',
            date: formattedDate,
            venue: config.venue || '',
          }}
          event={{
            name: eventName,
            eventType,
          }}
          results={toFinalResultData(finalResults)}
        />
      ) : (
        displayPolicy && (
          <ResultsListSheet
            eventName={eventName}
            relayNumber={relayNumber}
            results={qualificationResults}
            participants={participants}
            policy={displayPolicy}
            certification={certification}
            rulePackId={rulePackId}
          />
        )
      )}
    </div>
  );
}
