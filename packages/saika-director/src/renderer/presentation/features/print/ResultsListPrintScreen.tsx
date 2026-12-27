// SPDX-License-Identifier: Apache-2.0
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';
import { ResultsListSheet } from './components/ResultsListSheet';
import { PrintPreview } from './components/PrintPreview';
import { FinalResultSheet } from './components/FinalResultSheet';
import { useResultsListPrint } from './useResultsListPrint';

interface Props {
  config: BoardWindowConfig;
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

  const hasResults = isFinal
    ? finalResults.length > 0
    : qualificationResults.length > 0 || participants.some((participant) => participant.entryStatus !== 'COMPETING');

  return (
    <PrintPreview loading={loading} error={error} emptyMessage={hasResults ? undefined : 'No result data'}>
      {isFinal ? (
        <FinalResultSheet
          championship={{
            name: config.championshipName || '',
            date: new Date().toLocaleDateString('en-US', {
              year: 'numeric',
              month: 'long',
              day: 'numeric',
            }),
            venue: config.venue || '',
          }}
          event={{
            name: eventName,
            eventType,
          }}
          results={finalResults}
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
    </PrintPreview>
  );
}
