// SPDX-License-Identifier: Apache-2.0
import type { NodeState, ScreenStatus } from '../../shared/model';
import { renderConfirmed } from '../viewModel';

import { StatusPill } from './StatusPill';

/** The most recent report from the audience window. */
export function RenderStatus({ status }: { status?: ScreenStatus }) {
  const confirmed = !!status && renderConfirmed(status);
  let label = 'Render unconfirmed';
  if (!status) label = 'Screen not created';
  else if (!status.monitorAvailable) label = 'Monitor disconnected';
  else if (confirmed) label = status.config.standby ? 'Standby rendered' : 'Audience window rendered';
  return <StatusPill good={confirmed}>{label}</StatusPill>;
}

export function DisplayStatus({ status, node }: { status?: ScreenStatus; node: NodeState }) {
  return (
    <div className="display-status" aria-label="Display status" role="status">
      <RenderStatus status={status} />
      <span>
        {node.persistenceError
          ? 'Save not confirmed'
          : status?.appliedRevision === status?.config.revision && status
            ? 'Settings saved on display PC'
            : 'Settings not yet saved on display PC'}
      </span>
    </div>
  );
}

/** The requested, saved and rendered revisions of the screen. */
export function ConfirmationDetails({
  status,
  node,
  requested,
}: {
  status?: ScreenStatus;
  node: NodeState;
  /** The revision this editor last sent, if any. */
  requested: number | null;
}) {
  return (
    <details className="connection-details">
      <summary>Settings and rendering</summary>
      <div className="revision-strip">
        <div>
          <span>Requested</span>
          <strong>{(requested ?? status?.config.revision) ? `v${requested ?? status?.config.revision}` : '—'}</strong>
        </div>
        <div>
          <span>Saved on display PC</span>
          <strong>
            {node.persistenceError ? 'Unconfirmed' : status?.appliedRevision ? `v${status.appliedRevision}` : 'Not yet'}
          </strong>
        </div>
        <div>
          <span>Audience window</span>
          <strong>
            {status && renderConfirmed(status)
              ? `Rendered v${status.renderedRevision}`
              : status?.renderedRevision
                ? `Last v${status.renderedRevision} · unconfirmed`
                : 'Not confirmed'}
          </strong>
        </div>
      </div>
      <p>Use Identify to check the screen name at the monitor.</p>
    </details>
  );
}
