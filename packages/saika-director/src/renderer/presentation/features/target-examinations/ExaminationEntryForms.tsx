import { useState } from 'react';

import type {
  AppendTargetExaminationEntryPayload,
  TargetExaminationCaseDto,
  TargetExaminationEntryTypeDto,
  TargetExaminationEvidenceTypeDto,
} from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { toDateTimeLocalValue } from '../shared/common/dateUtils';

import { useEntryTypeSelection } from '../shared/cases/useEntryTypeSelection';
import { CaseField, caseInputClass } from '../shared/cases/CaseFields';
import { defaultEntryRule, entryOptions, EVIDENCE_OPTIONS } from './examinationPresentation';
import type { TargetExaminationCommands } from './examinationTypes';
import { spacedPanelClass } from '../shared/common/formClasses';

export function EvidenceForm({
  examination,
  saving,
  onCancel,
  onSubmitCommand,
}: {
  examination: TargetExaminationCaseDto;
  saving: boolean;
  onCancel: () => void;
  onSubmitCommand: TargetExaminationCommands['addEvidence'];
}) {
  const [type, setType] = useState<TargetExaminationEvidenceTypeDto>('CONTROL_SHEET');
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [contentHashSha256, setContentHashSha256] = useState('');
  const [collectedBy, setCollectedBy] = useState('');
  const [collectedAt, setCollectedAt] = useState(toDateTimeLocalValue(new Date(), 'minutes'));

  return (
    <form
      className={spacedPanelClass}
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmitCommand({
          caseId: examination.id,
          type,
          description,
          ...(reference.trim() ? { reference: reference.trim() } : {}),
          ...(contentHashSha256.trim() ? { contentHashSha256: contentHashSha256.trim() } : {}),
          collectedBy,
          collectedAt: new Date(collectedAt).toISOString(),
        }).then((succeeded) => {
          if (succeeded) onCancel();
        });
      }}
    >
      <h4 className="text-[13px] font-semibold text-vscode-text">Add examination item</h4>
      <div className="grid gap-3 md:grid-cols-2">
        <CaseField label="Item type">
          <select
            value={type}
            onChange={(event) => setType(event.target.value as TargetExaminationEvidenceTypeDto)}
            className={caseInputClass}
          >
            {EVIDENCE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </CaseField>
        <CaseField label="Collected at">
          <input
            required
            type="datetime-local"
            value={collectedAt}
            onChange={(event) => setCollectedAt(event.target.value)}
            className={caseInputClass}
          />
        </CaseField>
        <CaseField label="Reference or storage location">
          <input value={reference} onChange={(event) => setReference(event.target.value)} className={caseInputClass} />
        </CaseField>
        <CaseField label="Collected by">
          <input
            required
            value={collectedBy}
            onChange={(event) => setCollectedBy(event.target.value)}
            className={caseInputClass}
          />
        </CaseField>
      </div>
      <CaseField label="Description">
        <textarea
          required
          rows={2}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          className={caseInputClass}
        />
      </CaseField>
      <CaseField label="SHA-256 (optional, 64 hexadecimal characters)">
        <input
          value={contentHashSha256}
          onChange={(event) => setContentHashSha256(event.target.value)}
          className={`${caseInputClass} font-mono`}
        />
      </CaseField>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          Append evidence
        </Button>
      </div>
    </form>
  );
}

export function EntryForm({
  examination,
  saving,
  onCancel,
  onSubmitCommand,
}: {
  examination: TargetExaminationCaseDto;
  saving: boolean;
  onCancel: () => void;
  onSubmitCommand: TargetExaminationCommands['appendEntry'];
}) {
  const options = entryOptions(examination);
  const [statement, setStatement] = useState('');
  const [ruleReference, setRuleReference] = useState(defaultEntryRule(options[0]!.value, examination));
  const [officialName, setOfficialName] = useState('');

  const [type, setType] = useEntryTypeSelection<TargetExaminationEntryTypeDto>(
    options.map(({ value }) => value),
    'NOTE',
    (next) => {
      setStatement('');
      setRuleReference(defaultEntryRule(next, examination));
    },
  );
  return (
    <form
      className={spacedPanelClass}
      onSubmit={(event) => {
        event.preventDefault();
        const payload = {
          caseId: examination.id,
          type,
          statement,
          officialName,
          ...(ruleReference.trim() ? { ruleReference: ruleReference.trim() } : {}),
        } as AppendTargetExaminationEntryPayload;
        void onSubmitCommand(payload).then((succeeded) => {
          if (succeeded) onCancel();
        });
      }}
    >
      <h4 className="text-[13px] font-semibold text-vscode-text">Record examination action</h4>
      <div className="grid gap-3 md:grid-cols-2">
        <CaseField label="Action">
          <select
            value={type}
            onChange={(event) => {
              const next = event.target.value as TargetExaminationEntryTypeDto;
              setType(next);
              setRuleReference(defaultEntryRule(next, examination));
            }}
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
      <CaseField label="Statement / authorization">
        <textarea
          required
          rows={3}
          value={statement}
          onChange={(event) => setStatement(event.target.value)}
          className={caseInputClass}
        />
      </CaseField>
      <CaseField label={type === 'DECISION' ? 'Rule reference (required)' : 'Rule reference'}>
        <input
          required={type === 'DECISION'}
          value={ruleReference}
          onChange={(event) => setRuleReference(event.target.value)}
          className={caseInputClass}
        />
      </CaseField>
      {type === 'HOLD_RELEASED' && (
        <p className="text-xs text-vscode-warning">
          This authorizes Lane removal, session reset, and competition-data cleanup for the case scope.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          Append action
        </Button>
      </div>
    </form>
  );
}
