// SPDX-License-Identifier: Apache-2.0
import type { AppState, ScreenConfig } from '../../shared/model';
import { selectedSubjects, slotsForSelection } from '../selectionSlots';
import { displayedEntry, stateLabel, usesRankingRows } from '../viewModel';

import { operatorSources, operatorSubjects } from './catalogLabels';
import { StatusPill } from './StatusPill';

export function SourceDataStatus({ config, state }: { config: ScreenConfig; state: AppState }) {
  const resultRows = usesRankingRows(config, state.snapshots);
  const sources = operatorSources(state.sources);
  return (
    <section className="source-data-status" aria-label="Source data for requested settings">
      <h3>Data reception</h3>
      <p className="field-help">Last data received by this operator PC.</p>
      {!config.selections.length && <p className="muted">No content selected.</p>}
      {selectedSubjects(config.selections, state.snapshots).map(({ selection, entry }, index) => {
        const source = sources.find((candidate) => candidate.id === selection.sourceId);
        const subject = operatorSubjects(source?.catalog.subjects ?? []).find((s) => s.id === selection.subjectId);
        const targets = resultRows ? { ...selection, participantIds: [] } : selection;
        const issues =
          resultRows && entry?.snapshot.ranking?.kind === 'competition'
            ? []
            : slotsForSelection(targets, entry).filter(({ participant }) =>
                participant ? participant.dataState !== 'live' || !participant.historyComplete : !resultRows,
              );
        const receipt = entry ? new Date(entry.receivedAt) : null;
        const dataState = entry && displayedEntry(entry, Date.now()).state;
        return (
          <article key={index} className="subject-data-status">
            <strong>
              {source?.prefix}
              {source?.catalog.identity.name || selection.sourceId} · {subject?.prefix}
              {entry?.snapshot.label || subject?.label || selection.subjectId}
            </strong>
            <StatusPill good={dataState === 'live' && !issues.length}>
              {dataState ? stateLabel[dataState] : 'Waiting for data'}
            </StatusPill>
            <p className="field-help">
              Last received on this PC:{' '}
              {receipt ? (
                <time dateTime={Number.isNaN(receipt.valueOf()) ? undefined : receipt.toISOString()}>
                  {receipt.toLocaleString('en-GB')}
                </time>
              ) : (
                'Never'
              )}
            </p>
            {!!issues.length && entry && (
              <ul className="subject-data-issues">
                {issues.map(({ key, participant, requestedId }) => (
                  <li key={key}>
                    {participant
                      ? `${participant.laneName} · ${participant.name || 'Unnamed athlete'}: ${[
                          ...(participant.dataState !== 'live' ? [stateLabel[participant.dataState]] : []),
                          ...(!participant.historyComplete ? ['Partial history'] : []),
                        ].join(' · ')}`
                      : `${requestedId || 'Participants'}: Selected target unavailable`}
                  </li>
                ))}
              </ul>
            )}
            {(entry?.error || (!entry && source?.error)) && (
              <p className="inline-error">{entry?.error || source?.error}</p>
            )}
          </article>
        );
      })}
    </section>
  );
}
