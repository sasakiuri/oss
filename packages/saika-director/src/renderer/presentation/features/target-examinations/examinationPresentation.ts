import { HOLD_RELEASE_RULE_REFERENCE, targetExaminationEntryTypes } from '@/shared/targetExaminationLifecycle';
import type {
  TargetExaminationCaseDto,
  TargetExaminationEntryTypeDto,
  TargetExaminationEvidenceTypeDto,
  TargetExaminationIssueKindDto,
} from '@/shared/ipc/contracts';

export const ISSUE_OPTIONS: ReadonlyArray<{
  value: TargetExaminationIssueKindDto;
  label: string;
  ruleReferences: string;
}> = [
  { value: 'SIGHTING_COMPLAINT', label: 'Sighting complaint', ruleReferences: 'ISSF 6.10.5, 6.10.8' },
  { value: 'NO_SHOT_INDICATION', label: 'No shot indication', ruleReferences: 'ISSF 6.10.8, 6.10.9.3' },
  { value: 'UNEXPECTED_ZERO', label: 'Unexpected zero in Final', ruleReferences: 'ISSF 6.17.1.8' },
  { value: 'SCORE_VALUE_PROTEST', label: 'Shot-value protest', ruleReferences: 'ISSF 6.10.7, 6.10.8' },
  {
    value: 'PAPER_OR_RUBBER_FAILURE',
    label: 'Paper or rubber failure',
    ruleReferences: 'ISSF 6.10.6, 6.10.8',
  },
  { value: 'SINGLE_TARGET_FAILURE', label: 'Single target failure', ruleReferences: 'ISSF 6.10.9.2' },
  { value: 'RANGE_TARGET_FAILURE', label: 'Range target failure', ruleReferences: 'ISSF 6.10.9.1' },
  { value: 'OTHER', label: 'Other target issue', ruleReferences: 'ISSF 6.10.8' },
];

export const EVIDENCE_OPTIONS: ReadonlyArray<{ value: TargetExaminationEvidenceTypeDto; label: string }> = [
  { value: 'CONTROL_SHEET', label: 'Control sheet' },
  { value: 'BACKING_CARD', label: 'Backing card' },
  { value: 'BACKING_TARGET', label: 'Backing target' },
  { value: 'WITNESS_STRIP', label: 'Witness strip' },
  { value: 'RUBBER_BAND', label: 'Rubber band' },
  { value: 'RANGE_INCIDENT_REPORT', label: 'Range Incident Report' },
  { value: 'EST_LOG_PRINT', label: 'EST LOG print' },
  { value: 'EST_COMPUTER_RECORD', label: 'EST computer record' },
  { value: 'TARGET_FACE', label: 'Target face or frame' },
  { value: 'OTHER', label: 'Other evidence' },
];

const ENTRY_LABELS: Readonly<Record<TargetExaminationEntryTypeDto, string>> = {
  NOTE: 'Note',
  DECISION: 'Jury / RTS decision',
  HOLD_RELEASED: 'Release evidence hold',
  HOLD_REINSTATED: 'Reinstate evidence hold',
  CLOSED: 'Close case',
  REOPENED: 'Reopen case and reinstate hold',
  VOID: 'Void case',
};

/** The actions main accepts on the examination in its state, labelled for the official. */
export function entryOptions(
  examination: TargetExaminationCaseDto,
): Array<{ value: TargetExaminationEntryTypeDto; label: string }> {
  return targetExaminationEntryTypes(examination).map((value) => ({ value, label: ENTRY_LABELS[value] }));
}

export function defaultEntryRule(type: TargetExaminationEntryTypeDto, examination: TargetExaminationCaseDto): string {
  if (type === 'HOLD_RELEASED') return HOLD_RELEASE_RULE_REFERENCE;
  if (type === 'DECISION') return examination.ruleReferences;
  return '';
}

export function statusLabel(examination: TargetExaminationCaseDto): string {
  if (examination.status === 'VOID') return 'Void';
  if (examination.evidenceHoldActive) return 'Hold active';
  return examination.status === 'CLOSED' ? 'Closed' : 'Hold released';
}

export function statusClass(examination: TargetExaminationCaseDto): string {
  if (examination.status === 'VOID') return 'text-vscode-error';
  if (examination.evidenceHoldActive) return 'text-vscode-warning';
  return 'text-vscode-success';
}
