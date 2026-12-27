// SPDX-License-Identifier: Apache-2.0
import type { VistaParticipant } from '@sasakiuri/saika-protocol/Vista';

import type { SnapshotEntry } from '../../shared/model';
import { clockDisplay } from '../viewModel';

export function Clock({ clock, entry, now }: { clock: VistaParticipant['clock']; entry: SnapshotEntry; now: number }) {
  const value = clockDisplay(clock, entry, now);
  return value ? (
    <div className={`audience-clock ${value.confirmed ? 'confirmed' : ''}`}>
      <strong>{value.value}</strong>
      <span>{value.label}</span>
    </div>
  ) : (
    <div className="audience-clock">
      <span>Clock unavailable</span>
    </div>
  );
}
