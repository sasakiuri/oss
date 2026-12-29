// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from 'react';

import { paddedInputClass, stackedMediumLabelClass } from '../../shared/common/formClasses';
import type { useChampionshipAssignment } from '../useChampionshipAssignment';

interface ChoiceProps {
  label: string;
  value: string | number | null;
  disabled: boolean;
  onChoose: (value: string) => void | Promise<void>;
  children: ReactNode;
}

function Choice({ label, value, disabled, onChoose, children }: ChoiceProps) {
  return (
    <label className={stackedMediumLabelClass}>
      {label}
      <select
        value={value ?? ''}
        disabled={disabled}
        onChange={(event) => void onChoose(event.target.value)}
        className={`${paddedInputClass} disabled:opacity-50`}
      >
        {children}
      </select>
    </label>
  );
}

interface RelaySelectionFieldsProps {
  selection: ReturnType<typeof useChampionshipAssignment>;
  locked: boolean;
}

export function RelaySelectionFields({ selection, locked }: RelaySelectionFieldsProps) {
  const { selectedChampionship, relayNumbers } = selection;
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <Choice
        label="Championship"
        value={selection.selectedChampionshipId}
        disabled={locked}
        onChoose={selection.chooseChampionship}
      >
        <option value="">Select a championship</option>
        {selection.championships.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </Choice>
      <Choice
        label="Event"
        value={selection.selectedEventId}
        disabled={locked || selectedChampionship === null}
        onChoose={selection.chooseEvent}
      >
        <option value="">Select an event</option>
        {selectedChampionship?.events.map(({ id, name, eventType }) => (
          <option key={id} value={id}>
            {name} ({eventType})
          </option>
        ))}
      </Choice>
      <Choice
        label="Relay"
        value={selection.selectedRelay}
        disabled={locked || relayNumbers.length === 0}
        onChoose={(value) => selection.chooseRelay(value ? Number(value) : null)}
      >
        <option value="">Select a relay</option>
        {relayNumbers.map((number) => (
          <option key={number} value={number}>
            Relay {number}
          </option>
        ))}
      </Choice>
    </div>
  );
}
