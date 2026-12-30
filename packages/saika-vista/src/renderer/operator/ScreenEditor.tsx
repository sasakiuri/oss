// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useRef } from 'react';

import type { AppState, NodeState, ScreenConfig, ScreenStatus } from '../../shared/model';
import { editorSummary } from '../viewModel';

import { ConfirmationDetails, DisplayStatus } from './DisplayConfirmation';
import { ScreenActions } from './ScreenActions';
import { screenCatalog } from './screenCatalog';
import { AppearanceOptions, LayoutFields, MonitorFields, StartupOptions, ViewOptions } from './ScreenOptions';
import { SelectionEditor } from './SelectionEditor';
import { SourceDataStatus } from './SourceDataStatus';
import type { Run } from './types';
import { useScreenDraft } from './useScreenDraft';

export function ScreenEditor({
  initial,
  status,
  node,
  displayName,
  state,
  run,
  busy,
  dirty,
  onDeleted,
  onClose,
  onDirtyChange,
}: {
  initial: ScreenConfig;
  status?: ScreenStatus;
  node: NodeState;
  displayName: string;
  state: AppState;
  run: Run;
  busy: boolean;
  dirty: boolean;
  onDeleted: () => void;
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => titleRef.current?.focus(), []);
  const { draft, change, apply, requested, applying, message } = useScreenDraft({
    initial,
    status,
    dirty,
    onDirtyChange,
    run,
    nodeId: node.identity.sourceId,
  });
  const requestedSelections = status?.config.selections;
  const catalog = useMemo(
    () => screenCatalog(state.sources, draft.selections, requestedSelections),
    [state.sources, draft.selections, requestedSelections],
  );
  const { rankView, rankAllowed, valid, resultRows, count, pages } = editorSummary(
    draft,
    status ? initial : undefined,
    state,
  );
  return (
    <section className="screen-editor" aria-label="Screen editor">
      <div className="editor-header">
        <div className="editor-title">
          <div>
            <h2 ref={titleRef} tabIndex={-1}>
              {status ? initial.name : 'New audience screen'}
            </h2>
            <p>{displayName}</p>
          </div>
          <div className="editor-apply">
            <span className="draft-state">
              {dirty ? 'Unapplied changes' : node.persistenceError ? 'Storage unconfirmed' : 'No changes'}
            </span>
            <button type="button" className="secondary" disabled={busy} onClick={onClose}>
              Close editor
            </button>
            <button
              className="primary"
              type="submit"
              form={`screen-settings-${draft.id}`}
              disabled={
                busy || !valid || (!dirty && status?.appliedRevision === draft.revision && !node.persistenceError)
              }
            >
              {applying ? 'Applying…' : 'Apply to screen'}
            </button>
          </div>
        </div>
        {message && (
          <p className="apply-message" role="status">
            {message}
          </p>
        )}
      </div>
      <DisplayStatus status={status} node={node} />
      {status?.error && (
        <p role="alert" className="inline-error">
          {status.error}
        </p>
      )}
      {status && !status.monitorAvailable && (
        <p className="inline-error">The assigned monitor is disconnected. Choose an available monitor and apply.</p>
      )}
      <form
        id={`screen-settings-${draft.id}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) void apply();
        }}
      >
        <fieldset disabled={busy} className="editor-fields">
          <MonitorFields draft={draft} change={change} monitors={node.monitors} />
          <ViewOptions
            draft={draft}
            change={change}
            rankView={rankView}
            rankAllowed={rankAllowed}
            resultRows={resultRows}
          />
          <div className="section-heading">
            <h3>Content</h3>
            <button
              className="secondary"
              type="button"
              onClick={() =>
                change({
                  selections: [
                    ...draft.selections,
                    { sourceId: '', subjectId: '', participantIds: [], follow: 'lane', label: '' },
                  ],
                })
              }
            >
              + Add source
            </button>
          </div>
          {!draft.selections.length && (
            <p className="empty-note">Add a Lane or Director source to choose what this screen displays.</p>
          )}
          {draft.selections.map((selection, index) => (
            <SelectionEditor
              key={index}
              index={index}
              selection={selection}
              inspect={run}
              resultRows={resultRows}
              snapshots={state.snapshots}
              catalog={catalog}
              onChange={(next) => change({ selections: draft.selections.map((s, i) => (i === index ? next : s)) })}
              onRemove={() => change({ selections: draft.selections.filter((_, i) => i !== index) })}
            />
          ))}
          <LayoutFields draft={draft} change={change} resultRows={resultRows} count={count} pages={pages} />
          <AppearanceOptions draft={draft} change={change} resultRows={resultRows} />
          <StartupOptions draft={draft} change={change} />
        </fieldset>
      </form>
      {status && <SourceDataStatus config={status.config} snapshots={state.snapshots} catalog={catalog} />}
      <ConfirmationDetails status={status} node={node} requested={requested} />
      {status && (
        <ScreenActions
          status={status}
          nodeId={node.identity.sourceId}
          screenId={draft.id}
          local={node.identity.sourceId === state.local.identity.sourceId}
          run={run}
          busy={busy}
          onDeleted={onDeleted}
        />
      )}
    </section>
  );
}
