// SPDX-License-Identifier: Apache-2.0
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
