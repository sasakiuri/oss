// SPDX-License-Identifier: Apache-2.0
import { SCREEN_VIEWS, type ScreenStatus } from '../../shared/model';

import { RenderStatus } from './DisplayConfirmation';
import type { Run } from './types';

interface ScreenCardProps {
  nodeId: string;
  screen: ScreenStatus;
  monitorLabel: string | undefined;
  selected: boolean;
  onSelect: () => void;
  busy: boolean;
  controlled: boolean;
  run: Run;
}

export function ScreenCard({
  nodeId,
  screen,
  monitorLabel,
  selected,
  onSelect,
  busy,
  controlled,
  run,
}: ScreenCardProps) {
  const { config } = screen;
  return (
    <article className={`screen-card ${selected ? 'selected' : ''}`}>
      <button
        className="screen-select"
        aria-pressed={selected}
        onClick={() => {
          if (!selected) onSelect();
        }}
      >
        <div>
          <h3>{config.name}</h3>
          <p>
            {monitorLabel || 'Disconnected monitor'}
            {' · '}
            {config.standby ? 'Standby' : SCREEN_VIEWS[config.view].label} · {config.selections.length}{' '}
            {config.selections.length === 1 ? 'source' : 'sources'}
          </p>
          <RenderStatus status={screen} />
        </div>
      </button>
      <div className="card-actions">
        <button
          className="text-button"
          disabled={busy}
          onClick={() => {
            void run({
              type: 'identify',
              nodeId,
              screenId: config.id,
            });
          }}
        >
          Identify
        </button>
        <button
          className="text-button"
          disabled={busy || controlled || screen.conflictingRevision !== undefined}
          title={
            screen.conflictingRevision !== undefined ? 'Review and apply the conflicting settings first.' : undefined
          }
          onClick={() => {
            void run({
              type: 'apply',
              nodeId,
              config: {
                ...config,
                revision: config.revision + 1,
                standby: !config.standby,
              },
            });
          }}
        >
          {config.standby ? 'Resume display' : 'Standby'}
        </button>
      </div>
    </article>
  );
}
