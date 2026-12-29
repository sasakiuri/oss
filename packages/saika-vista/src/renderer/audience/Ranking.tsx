// SPDX-License-Identifier: Apache-2.0
import type { ScreenConfig, SnapshotEntry } from '../../shared/model';
import { pageAt, publicationLabel, scoreText } from '../viewModel';

import { Clock } from './Clock';

export function Ranking({
  entry,
  config,
  elapsed,
  now,
}: {
  entry: SnapshotEntry | undefined;
  config: ScreenConfig;
  elapsed: number;
  now: number;
}) {
  if (!entry?.snapshot.ranking)
    return (
      <div className="audience-empty">
        <h2>Waiting for published standings</h2>
        <p>Competition standings are provided by Saika Director.</p>
      </div>
    );
  const { ranking, definition } = entry.snapshot;
  const page = pageAt(config, ranking.rows.length, elapsed);
  return (
    <section className="ranking-panel">
      <div className="ranking-heading">
        <div>
          <span className="eyebrow">{ranking.scope}</span>
          <h2>{entry.snapshot.label}</h2>
          <p className={`publication ${entry.state === 'live' ? '' : 'unconfirmed'}`}>{publicationLabel(entry)}</p>
        </div>
        <Clock clock={ranking.kind === 'competition' ? null : entry.snapshot.clock} entry={entry} now={now} />
      </div>
      <div className="ranking-table-space" style={{ '--ranking-rows': page.slots } as React.CSSProperties}>
        <table className="ranking-table">
          <thead>
            <tr>
              <th>Rank</th>
              <th>Athlete</th>
              <th>Affiliation</th>
              <th>Score</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {ranking.rows.slice(page.start, page.start + page.slots).map((row) => (
              <tr key={row.id}>
                <td className="rank-number">{row.rank ?? '—'}</td>
                <td className="ranking-name">{row.name}</td>
                <td>{row.affiliation || '—'}</td>
                <td className="ranking-score">{scoreText(row.total, definition)}</td>
                <td>{row.classification || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="page-indicator">
        Page {page.page + 1} / {page.pages}
        {config.autoRotate && ` · ${config.pageSeconds}s per page`}
      </div>
    </section>
  );
}
