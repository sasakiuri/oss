// SPDX-License-Identifier: Apache-2.0
import { memo, useMemo } from 'react';

import appIcon from '../../resources/appIcon.png';
import type { AudienceState, ScreenConfig, SnapshotEntry } from '../shared/model';

import { Clock } from './audience/Clock';
import { audienceLayout, audiencePage } from './audience/layout';
import { Ranking } from './audience/Ranking';
import { TargetCard } from './audience/TargetCard';
import { useAudienceDisplay } from './useAudienceDisplay';
import { publicationLabel } from './viewModel';

function AudienceHeader({
  name,
  entry,
  mixed,
  resultRows,
  now,
}: {
  name: string;
  entry: SnapshotEntry | undefined;
  mixed: boolean | undefined;
  resultRows: boolean;
  now: number;
}) {
  const ranking = entry?.snapshot.ranking;
  const published = resultRows && ranking?.kind === 'competition' ? ranking : null;
  return (
    <header className="audience-header">
      <div className="audience-brand">
        <img className="brand-symbol" src={appIcon} alt="" /> Saika <span>Vista</span>
      </div>
      <div className="audience-event">
        <strong>{entry?.snapshot.label || name}</strong>
        <span>
          {published
            ? published.scope
            : mixed
              ? 'Multiple sessions'
              : entry?.snapshot.phase || 'Waiting for competition'}
        </span>
      </div>
      {entry && !published && <Clock clock={entry.snapshot.clock} entry={entry} now={now} />}
    </header>
  );
}

function filterLabel(config: ScreenConfig) {
  if (config.shotFilter === 'all') return 'All shots';
  if (config.shotFilter === 'series') return 'Current series';
  return `Recent ${config.recentShots} shots`;
}

const AudienceFooter = memo(function AudienceFooter({
  config,
  resultRows,
  page,
  pages,
}: {
  config: ScreenConfig;
  resultRows: boolean;
  page: number;
  pages: number;
}) {
  return (
    <footer className="audience-footer">
      <span>{config.name}</span>
      {!resultRows && (
        <>
          <span>
            {filterLabel(config)} · {config.zoom === 1 ? 'Full target' : `${config.zoom}× zoom`}
          </span>
          <span>
            Page {page + 1} / {pages}
          </span>
        </>
      )}
    </footer>
  );
});

export function AudienceView({
  state,
  now = Date.now(),
  elapsed = 0,
}: {
  state: AudienceState;
  now?: number;
  elapsed?: number;
}) {
  const { config, entries } = state;
  const layout = useMemo(() => audienceLayout(config, entries), [config, entries]);
  const { resultRows, slots } = layout;
  const { page, columns, rows, visible, mixed, selectedEntry, rankingEntry } = audiencePage(layout, elapsed, now);
  return (
    <main className={`audience view-${config.view}`}>
      {!config.standby && (
        <AudienceHeader name={config.name} entry={selectedEntry} mixed={mixed} resultRows={resultRows} now={now} />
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
        <AudienceFooter config={config} resultRows={resultRows} page={page.page} pages={page.pages} />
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
