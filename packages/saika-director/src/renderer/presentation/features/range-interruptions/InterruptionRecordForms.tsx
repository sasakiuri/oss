// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import type { AppendRangeInterruptionEntryPayload, RangeInterruptionCaseDto } from '@/shared/ipc/contracts';

import { spacedPanelClass } from '../shared/common/formClasses';

import { useEntryTypeSelection } from '../shared/cases/useEntryTypeSelection';
import { CaseField, caseInputClass } from '../shared/cases/CaseFields';

import { FormButtons } from './InterruptionFields';
import { type FormProps } from './interruptionPresentationTypes';
import { interruptionEntryPolicy } from './interruptionRecoveryState';
import { toDateTimeLocalValue } from '../shared/common/dateUtils';

export function EndInterruptionForm({ interruption, saving, onCancel, onSubmitCommand }: FormProps<'appendEntry'>) {
  const [occurredAt, setOccurredAt] = useState(toDateTimeLocalValue(new Date(), 'seconds'));
  const [statement, setStatement] = useState('The interruption ended and the athlete is ready for the Jury decision.');
  const [officialName, setOfficialName] = useState(interruption.openedBy);
  return (
    <form
      className={spacedPanelClass}
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmitCommand({
          caseId: interruption.id,
          type: 'ENDED',
          occurredAt: new Date(occurredAt).toISOString(),
          statement,
          officialName,
        }).then((succeeded) => {
          if (succeeded) onCancel();
        });
      }}
    >
      <h4 className="text-[13px] font-semibold text-vscode-text">End interruption and calculate lost time</h4>
      <div className="grid gap-3 md:grid-cols-2">
        <CaseField label="Ended at">
          <input
            required
            type="datetime-local"
            step={1}
            value={occurredAt}
            onChange={(event) => setOccurredAt(event.target.value)}
            className={caseInputClass}
          />
        </CaseField>
        <CaseField label="Official name">
          <input
            required
            value={officialName}
            onChange={(event) => setOfficialName(event.target.value)}
            className={caseInputClass}
          />
        </CaseField>
      </div>
      <CaseField label="Statement">
        <textarea
          required
          rows={2}
          value={statement}
          onChange={(event) => setStatement(event.target.value)}
          className={caseInputClass}
        />
      </CaseField>
      <FormButtons saving={saving} submitLabel="End interruption" onCancel={onCancel} />
    </form>
  );
}

export function LaneOperationForm({
  title,
  description,
  submitLabel,
  defaultOfficial,
  saving,
  onCancel,
  onSubmit,
}: {
  title: string;
  description: string;
  submitLabel: string;
  defaultOfficial: string;
  saving: boolean;
  onCancel: () => void;
  onSubmit: (officialName: string) => Promise<void>;
}) {
  const [officialName, setOfficialName] = useState(defaultOfficial);
  return (
    <form
      className={spacedPanelClass}
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit(officialName);
      }}
    >
      <h4 className="text-[13px] font-semibold text-vscode-text">{title}</h4>
      <p className="text-xs leading-5 text-vscode-text-muted">{description}</p>
      <CaseField label="Official name">
        <input
          required
          value={officialName}
          onChange={(event) => setOfficialName(event.target.value)}
          className={caseInputClass}
        />
      </CaseField>
      <FormButtons saving={saving} submitLabel={submitLabel} onCancel={onCancel} />
    </form>
  );
}

/** Audit actions that need only a statement and an optional rule reference. */
type GenericEntryType = Extract<
  AppendRangeInterruptionEntryPayload,
  { type: 'NOTE' | 'CLOSED' | 'REOPENED' | 'VOID' }
>['type'];

export function GenericEntryForm({
  interruption,
  allowFinalization,
  saving,
  onCancel,
  onSubmitCommand,
}: FormProps<'appendEntry'> & { allowFinalization: boolean }) {
  const options = entryOptions(interruption, allowFinalization);
  const [statement, setStatement] = useState('');
  const [officialName, setOfficialName] = useState('');
  const [ruleReference, setRuleReference] = useState('');
  const [type, setType] = useEntryTypeSelection<GenericEntryType>(
    options.map(({ value }) => value),
    'NOTE',
    () => {
      setStatement('');
      setRuleReference('');
    },
  );
  return (
    <form
      className={spacedPanelClass}
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmitCommand({
          caseId: interruption.id,
          type,
          occurredAt: new Date().toISOString(),
          statement,
          officialName,
          ...(ruleReference.trim() ? { ruleReference: ruleReference.trim() } : {}),
        }).then((succeeded) => {
          if (succeeded) onCancel();
        });
      }}
    >
      <h4 className="text-[13px] font-semibold text-vscode-text">Record audit action</h4>
      <div className="grid gap-3 md:grid-cols-2">
        <CaseField label="Action">
          <select
            value={type}
            onChange={(event) => setType(event.target.value as GenericEntryType)}
            className={caseInputClass}
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </CaseField>
        <CaseField label="Official name">
          <input
            required
            value={officialName}
            onChange={(event) => setOfficialName(event.target.value)}
            className={caseInputClass}
          />
        </CaseField>
      </div>
      <CaseField label="Statement">
        <textarea
          required
          rows={2}
          value={statement}
          onChange={(event) => setStatement(event.target.value)}
          className={caseInputClass}
        />
      </CaseField>
      <CaseField label="Rule reference">
        <input
          value={ruleReference}
          onChange={(event) => setRuleReference(event.target.value)}
          className={caseInputClass}
        />
      </CaseField>
      <FormButtons saving={saving} submitLabel="Append action" onCancel={onCancel} />
    </form>
  );
}

const GENERIC_ENTRY_LABELS: Readonly<Record<GenericEntryType, string>> = {
  NOTE: 'Note',
  CLOSED: 'Close record and release hold',
  REOPENED: 'Reopen record and reinstate hold',
  VOID: 'Void record',
};

/**
 * The audit entries main accepts now. Outside a closed record, closing and voiding wait for the Lane and Qualification
 * recovery (`allowFinalization`).
 */
function entryOptions(
  interruption: RangeInterruptionCaseDto,
  allowFinalization: boolean,
): Array<{ value: GenericEntryType; label: string }> {
  const { allows } = interruptionEntryPolicy(interruption);
  return (Object.keys(GENERIC_ENTRY_LABELS) as GenericEntryType[])
    .filter(allows)
    .filter((type) => interruption.status === 'CLOSED' || type === 'NOTE' || allowFinalization)
    .map((value) => ({ value, label: GENERIC_ENTRY_LABELS[value] }));
}
