// SPDX-License-Identifier: Apache-2.0
import { AlertTriangle } from 'lucide-react';

import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';

interface LastCommandProps {
  command: NonNullable<MqttControlSnapshotDto['lastCommand']>;
  singleOperator: boolean;
}

export function LastCommand({ command, singleOperator }: LastCommandProps) {
  return (
    <details open={singleOperator && !command.success} className="mt-4 border-t border-vscode-border pt-3">
      <summary className="text-xs font-semibold text-vscode-text">Last command: {command.action}</summary>
      <div className="mt-3 grid gap-1.5 border-t border-vscode-border pt-3 text-xs">
        {command.lanes.map((lane) => (
          <div key={lane.laneId} className="flex justify-between gap-4">
            <code className="text-vscode-dimmed">{lane.laneId}</code>
            <span
              className={
                lane.status !== 'done'
                  ? 'text-vscode-error'
                  : lane.warning
                    ? 'text-vscode-warning'
                    : 'text-vscode-success'
              }
            >
              {lane.status}
              {lane.error ? ` — ${lane.error.message}` : ''}
              {lane.warning ? ` — warning: ${lane.warning}` : ''}
            </span>
          </div>
        ))}
      </div>
    </details>
  );
}

interface RunWarningsProps {
  setupPending: boolean;
  pendingJoins: number;
  hasResultContext: boolean;
  canPublishResults: boolean;
  activeCompetition: Pick<MqttControlSnapshotDto['competitions'][number], 'cleanupPreparedAt'> | null;
}

function resultWarning({ activeCompetition, setupPending, hasResultContext, canPublishResults }: RunWarningsProps) {
  if (!activeCompetition || activeCompetition.cleanupPreparedAt) return null;
  if (hasResultContext) {
    return canPublishResults
      ? null
      : 'Finishing before the match starts will abandon the competition without saving results.';
  }
  if (setupPending) return null;
  return 'No championship assignment is linked. Results will not be saved to championship management.';
}

function RunWarning({ message, margin }: { message: string; margin: 'mt-3' | 'mt-4' }) {
  return (
    <div
      className={`${margin} flex items-start gap-2 border-l-2 border-vscode-warning pl-3 text-xs leading-5 text-vscode-warning`}
      role="status"
    >
      <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
      <p>{message}</p>
    </div>
  );
}

export function RunWarnings(props: RunWarningsProps) {
  const { setupPending, pendingJoins } = props;
  const warning = resultWarning(props);
  return (
    <>
      {setupPending && (
        <p className="mt-3 text-xs text-vscode-warning" role="status">
          Relay setup incomplete. Review the original assignments and retry relay setup before sighting.
        </p>
      )}
      {!setupPending && pendingJoins > 0 && (
        <RunWarning
          margin="mt-4"
          message={`${pendingJoins} Lane membership confirmation(s) are pending. Select those Lanes and retry joining, or remove them before starting the competition.`}
        />
      )}
      {warning && <RunWarning margin="mt-3" message={warning} />}
    </>
  );
}
