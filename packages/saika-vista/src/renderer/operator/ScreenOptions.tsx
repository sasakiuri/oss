// SPDX-License-Identifier: Apache-2.0
import { EDITOR_VIEWS, SCREEN_VIEWS, type Monitor, type ScreenConfig } from '../../shared/model';

import { operatorMonitors } from './catalogLabels';
import { NumberField } from './NumberField';
import type { ChangeDraft } from './useScreenDraft';

type DraftFields = { draft: ScreenConfig; change: ChangeDraft };

export function MonitorFields({ draft, change, monitors }: DraftFields & { monitors: Monitor[] }) {
  return (
    <div className="form-row">
      <label className="field">
        Screen name
        <input value={draft.name} required maxLength={200} onChange={(event) => change({ name: event.target.value })} />
      </label>
      <label className="field">
        Monitor
        <select value={draft.monitorId} onChange={(event) => change({ monitorId: event.target.value })}>
          {operatorMonitors(monitors).map((m) => (
            <option key={m.id} value={m.id}>
              {m.label} · {m.width} × {m.height}
              {m.primary ? ' · primary' : ''}
            </option>
          ))}
          {!monitors.some((m) => m.id === draft.monitorId) && (
            <option value={draft.monitorId}>Disconnected monitor</option>
          )}
        </select>
      </label>
    </div>
  );
}

export function ViewOptions({
  draft,
  change,
  rankView,
  rankAllowed,
  resultRows,
}: DraftFields & {
  rankView: boolean;
  rankAllowed: boolean;
  resultRows: boolean;
}) {
  return (
    <>
      <div className="view-selector" role="group" aria-label="Display view">
        {EDITOR_VIEWS.map((view) => (
          <button
            key={view}
            type="button"
            className={draft.view === view ? 'selected' : ''}
            aria-pressed={draft.view === view}
            onClick={() => change({ view, page: 0 })}
          >
            {SCREEN_VIEWS[view].label}
          </button>
        ))}
      </div>
      {rankView && !rankAllowed && (
        <p className="inline-error">
          Ranking and final standings require one Saika Director subject. Lane sources support target grid and athlete
          focus.
        </p>
      )}
      {resultRows && (
        <p className="field-help">
          Rankings and competition results in Final display the complete selected result scope. Lane and athlete
          selections below are retained for target views and do not filter these results.
        </p>
      )}
      {draft.view === 'final' && !resultRows && (
        <p className="field-help">
          Final shows selected targets for live standings. Competition results show all result rows, including other
          relays, using Director's result scores and places. Their publication state is shown separately.
        </p>
      )}
    </>
  );
}

/** Page size, rotation and starting page, with the page count this PC can determine. */
export function LayoutFields({
  draft,
  change,
  resultRows,
  count,
  pages,
}: DraftFields & {
  resultRows: boolean;
  count: number | null;
  pages: number | null;
}) {
  return (
    <>
      <h3>Layout & rotation</h3>
      <div className="form-row three">
        <NumberField
          label={resultRows ? 'Rows per page' : 'Targets per page'}
          value={draft.slots}
          integerOnly
          disabled={SCREEN_VIEWS[draft.view].singleSlot}
          max={100}
          onChange={(slots) => change({ slots, page: 0 })}
        />
        <NumberField
          label="Seconds per page"
          disabled={!draft.autoRotate}
          value={draft.pageSeconds}
          max={3600}
          step="any"
          onChange={(pageSeconds) => change({ pageSeconds })}
        />
        <NumberField
          label="Starting page"
          integerOnly
          value={draft.page + 1}
          max={pages === null ? undefined : Math.max(pages, draft.page + 1)}
          onChange={(page) => change({ page: page - 1 })}
        />
      </div>
      <label className="check-field">
        <input
          type="checkbox"
          checked={draft.autoRotate}
          onChange={(event) => change({ autoRotate: event.target.checked })}
        />
        Rotate pages automatically
      </label>
      <p className="field-help">
        {count === null
          ? 'Position and page counts are unavailable on this PC. Set a starting page and confirm it on the audience screen.'
          : `${count} selected ${count === 1 ? 'position' : 'positions'} · ${pages} ${pages === 1 ? 'page' : 'pages'}.`}{' '}
        {resultRows && ' Rows scale to fit the screen; fewer rows give larger text.'}
      </p>
    </>
  );
}

/** Target zoom and shot filtering, which result rows do not use. */
export function AppearanceOptions({
  draft,
  change,
  resultRows,
}: DraftFields & {
  resultRows: boolean;
}) {
  return (
    <details className="editor-options">
      <summary>Target appearance</summary>
      <div className="form-row three">
        <label className="field">
          Target zoom
          <select
            disabled={resultRows}
            value={draft.zoom}
            onChange={(event) => change({ zoom: Number(event.target.value) })}
          >
            {[1, 2, 3, 4, 6, 8, 12, 16].map((zoom) => (
              <option value={zoom} key={zoom}>
                {zoom === 1 ? 'Full target' : `${zoom}× · center fixed`}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Shot display
          <select
            disabled={resultRows}
            value={draft.shotFilter}
            onChange={(event) => change({ shotFilter: event.target.value as ScreenConfig['shotFilter'] })}
          >
            <option value="all">All shots</option>
            <option value="series">Current series</option>
            <option value="recent">Recent shots</option>
          </select>
        </label>
        <NumberField
          label="Recent shot count"
          integerOnly
          disabled={resultRows || draft.shotFilter !== 'recent'}
          value={draft.recentShots}
          max={1000}
          onChange={(recentShots) => change({ recentShots })}
        />
      </div>
    </details>
  );
}

export function StartupOptions({ draft, change }: DraftFields) {
  return (
    <details className="editor-options">
      <summary>Startup and standby</summary>
      <label className="check-field">
        <input
          type="checkbox"
          checked={draft.standby}
          onChange={(event) => change({ standby: event.target.checked })}
        />
        Show standby screen
      </label>
      <label className="check-field">
        <input
          type="checkbox"
          checked={draft.autoStart}
          onChange={(event) => change({ autoStart: event.target.checked })}
        />
        Open this audience screen automatically when Vista starts
      </label>
      <p className="field-help">
        Standby keeps receiving updates. For unattended startup, also enable “Start Vista at login” on the display PC.
      </p>
    </details>
  );
}
