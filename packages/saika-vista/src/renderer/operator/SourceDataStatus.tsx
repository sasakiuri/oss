// SPDX-License-Identifier: Apache-2.0
import type { ScreenConfig, Selection, SnapshotEntry } from '../../shared/model';
import { selectedSubjects, slotsForSelection, type DisplaySlot } from '../selectionSlots';
import { displayedEntry, stateLabel, usesRankingRows } from '../viewModel';

import type { ScreenCatalog } from './screenCatalog';
import { StatusPill } from './StatusPill';

/** Published competition standings do not depend on an individual Lane's live data. */
function receptionIssues(selection: Selection, entry: SnapshotEntry | undefined, resultRows: boolean): DisplaySlot[] {
  if (resultRows && entry?.snapshot.ranking?.kind === 'competition') return [];
  const targets = resultRows ? { ...selection, participantIds: [] } : selection;
  return slotsForSelection(targets, entry).filter(({ participant }) => {
    if (!participant) return !resultRows;
    return participant.dataState !== 'live' || !participant.historyComplete;
  });
}

function issueText({ participant, requestedId }: DisplaySlot): string {
  if (!participant) return `${requestedId || 'Participants'}: Selected target unavailable`;
  const details: string[] = [];
  if (participant.dataState !== 'live') details.push(stateLabel[participant.dataState]);
  if (!participant.historyComplete) details.push('Partial history');
  return `${participant.laneName} · ${participant.name || 'Unnamed athlete'}: ${details.join(' · ')}`;
}

export function SourceDataStatus({
  config,
  snapshots,
  catalog,
}: {
  config: ScreenConfig;
  snapshots: SnapshotEntry[];
  catalog: ScreenCatalog;
}) {
  const resultRows = usesRankingRows(config, snapshots);
  return (
    <section className="source-data-status" aria-label="Source data for requested settings">
      <h3>Data reception</h3>
      <p className="field-help">Last data received by this operator PC.</p>
      {!config.selections.length && <p className="muted">No content selected.</p>}
      {selectedSubjects(config.selections, snapshots).map(({ selection, entry }, index) => {
        const source = catalog.sourceById.get(selection.sourceId);
        const subject = catalog.subjects.get(selection.sourceId)?.byId.get(selection.subjectId);
        const issues = receptionIssues(selection, entry, resultRows);
        const error = entry ? entry.error : source?.error;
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
                {issues.map((slot) => (
                  <li key={slot.key}>{issueText(slot)}</li>
                ))}
              </ul>
            )}
            {error && <p className="inline-error">{error}</p>}
          </article>
        );
      })}
    </section>
  );
}
