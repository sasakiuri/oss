import {
  TARGET_EXAMINATION_ISSUE_KINDS,
  TARGET_EXAMINATION_EVIDENCE_TYPES,
} from '@/shared/ipc/contracts/targetExaminations.contract';
import { HOLD_RELEASE_RULE_REFERENCE, targetExaminationEntryTypes } from '@/shared/targetExaminationLifecycle';
import type {
  TargetExaminationCaseDto,
  TargetExaminationEntryTypeDto,
  TargetExaminationEvidenceTypeDto,
  TargetExaminationIssueKindDto,
} from '@/shared/ipc/contracts';

const ISSUE_DETAILS: Record<TargetExaminationIssueKindDto, { label: string; ruleReferences: string }> = {
  SIGHTING_COMPLAINT: { label: 'Sighting complaint', ruleReferences: 'ISSF 6.10.5, 6.10.8' },
  NO_SHOT_INDICATION: { label: 'No shot indication', ruleReferences: 'ISSF 6.10.8, 6.10.9.3' },
  UNEXPECTED_ZERO: { label: 'Unexpected zero in Final', ruleReferences: 'ISSF 6.17.1.8' },
  SCORE_VALUE_PROTEST: { label: 'Shot-value protest', ruleReferences: 'ISSF 6.10.7, 6.10.8' },
  PAPER_OR_RUBBER_FAILURE: { label: 'Paper or rubber failure', ruleReferences: 'ISSF 6.10.6, 6.10.8' },
  SINGLE_TARGET_FAILURE: { label: 'Single target failure', ruleReferences: 'ISSF 6.10.9.2' },
  RANGE_TARGET_FAILURE: { label: 'Range target failure', ruleReferences: 'ISSF 6.10.9.1' },
  OTHER: { label: 'Other target issue', ruleReferences: 'ISSF 6.10.8' },
};
export const ISSUE_OPTIONS = TARGET_EXAMINATION_ISSUE_KINDS.map((value) => ({ value, ...ISSUE_DETAILS[value] }));
const EVIDENCE_LABELS: Record<TargetExaminationEvidenceTypeDto, string> = {
  CONTROL_SHEET: 'Control sheet',
  BACKING_CARD: 'Backing card',
  BACKING_TARGET: 'Backing target',
  WITNESS_STRIP: 'Witness strip',
  RUBBER_BAND: 'Rubber band',
  RANGE_INCIDENT_REPORT: 'Range Incident Report',
  EST_LOG_PRINT: 'EST LOG print',
  EST_COMPUTER_RECORD: 'EST computer record',
  TARGET_FACE: 'Target face or frame',
  OTHER: 'Other evidence',
};
export const EVIDENCE_OPTIONS = TARGET_EXAMINATION_EVIDENCE_TYPES.map((value) => ({
  value,
  label: EVIDENCE_LABELS[value],
}));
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
