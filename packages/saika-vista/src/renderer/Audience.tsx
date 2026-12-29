// SPDX-License-Identifier: Apache-2.0
import appIcon from '../../resources/appIcon.png';
import { findEntry, sameSubject, type AudienceState } from '../shared/model';

import { Clock } from './audience/Clock';
import { Ranking } from './audience/Ranking';
import { TargetCard } from './audience/TargetCard';
import { useAudienceDisplay } from './useAudienceDisplay';
import { displayedEntry, pageAt, publicationLabel, selectedSlots, usesRankingRows } from './viewModel';

export function AudienceView({
  state,
  now = Date.now(),
  elapsed = 0,
}: {
  state: AudienceState;
  now?: number;
  elapsed?: number;
}) {
  const { config } = state;
  const entries = state.entries.map((entry) => displayedEntry(entry, now));
  const slots = selectedSlots(config, entries);
  const page = pageAt(config, slots.length, elapsed);
  const capacity = Math.min(page.slots, slots.length);
  const columns = Math.max(1, Math.ceil(Math.sqrt(capacity)));
  const rows = Math.max(1, Math.ceil(capacity / columns));
  // A subject's phase and clock apply only to its own page, regardless of arrival order.
  const visible = slots.slice(page.start, page.start + page.slots);
  const first = visible[0];
  const mixed = first && visible.some((slot) => !sameSubject(first.selection, slot.selection));
  const selectedEntry = mixed ? undefined : first?.entry;
  const resultRows = usesRankingRows(config, entries);
  const firstSelection = config.selections[0];
  const rankingEntry = resultRows && firstSelection ? findEntry(entries, firstSelection) : undefined;
  const competitionResults = resultRows && selectedEntry?.snapshot.ranking?.kind === 'competition';
  return (
    <main className={`audience view-${config.view}`}>
      {!config.standby && (
        <header className="audience-header">
          <div className="audience-brand">
            <img className="brand-symbol" src={appIcon} alt="" /> Saika <span>Vista</span>
          </div>
          <div className="audience-event">
            <strong>{selectedEntry?.snapshot.label || config.name}</strong>
            <span>
              {competitionResults
                ? selectedEntry.snapshot.ranking!.scope
                : mixed
                  ? 'Multiple sessions'
                  : selectedEntry?.snapshot.phase || 'Waiting for competition'}
            </span>
          </div>
          {selectedEntry && !competitionResults && (
            <Clock clock={selectedEntry.snapshot.clock} entry={selectedEntry} now={now} />
          )}
        </header>
      )}
      {config.standby ? (
        <section className="standby">
          <h1>Standby</h1>
          <p>{config.name}</p>
        </section>
      ) : resultRows ? (
        <Ranking entry={rankingEntry} config={config} elapsed={elapsed} now={now} />
      ) : (
        <>
          {config.view === 'final' && (
            <div className="final-publication">
              {selectedEntry ? publicationLabel(selectedEntry) : 'Waiting for standings'}
            </div>
          )}
          {slots.length ? (
            <section
              className="target-grid"
              style={{ '--columns': String(columns), '--rows': String(rows) } as React.CSSProperties}
            >
              {visible.map((slot) => (
                <TargetCard key={slot.key} slot={slot} config={config} now={now} />
              ))}
            </section>
          ) : (
            <section className="audience-empty">
              <h2>Waiting for competition</h2>
            </section>
          )}
        </>
      )}
      {!config.standby && (
        <footer className="audience-footer">
          <span>{config.name}</span>
          {!resultRows && (
            <span>
              {`${config.shotFilter === 'all' ? 'All shots' : config.shotFilter === 'series' ? 'Current series' : `Recent ${config.recentShots} shots`} · ${config.zoom === 1 ? 'Full target' : `${config.zoom}× zoom`}`}
            </span>
          )}
          {!resultRows && (
            <span>
              Page {page.page + 1} / {page.pages}
            </span>
          )}
        </footer>
      )}
      {state.identifyUntil > now && (
        <div className="identify-overlay">
          <span className="eyebrow">DISPLAY IDENTIFICATION</span>
          <h1>{config.name}</h1>
          <p>Screen {config.monitorId}</p>
        </div>
      )}
    </main>
  );
}

export function Audience() {
  const display = useAudienceDisplay();
  return display ? (
    <AudienceView {...display} />
  ) : (
    <main className="audience">
      <section className="standby">
        <p className="eyebrow">SAIKA VISTA</p>
        <h1>Preparing the display</h1>
        <p>Waiting for the display connection.</p>
      </section>
    </main>
  );
}
