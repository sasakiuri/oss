// SPDX-License-Identifier: Apache-2.0
import type { CASE_ENTRY_TYPES, CASE_STATUSES } from './ipc/contracts/caseEntry.schema';
import { lifecycleEntryTypes, lifecycleStatus, type Lifecycle } from './procedureLifecycle';

export type CaseEntryType = (typeof CASE_ENTRY_TYPES)[number];
export type CaseStatus = (typeof CASE_STATUSES)[number];

/**
 * The lifecycle of a case that officials refer, resolve, reopen, close or void (adjudication and irregular shot
 * cases); main records by it and the renderer offers its entry types.
 */
export const CASE_LIFECYCLE: Lifecycle<CaseEntryType, CaseStatus> = {
  NOTE: { from: 'ANY', to: null },
  REFERRED: { from: ['OPEN'], to: 'REFERRED', refusal: 'Only an open case can be referred' },
  RESOLVED: { from: ['OPEN', 'REFERRED'], to: 'RESOLVED', refusal: 'Only an open or referred case can be resolved' },
  CLOSED: { from: ['RESOLVED'], to: 'CLOSED', refusal: 'Resolve the case before closing it' },
  REOPENED: { from: ['RESOLVED', 'CLOSED'], to: 'OPEN', refusal: 'Only a resolved or closed case can be reopened' },
  VOID: {
    from: ['OPEN', 'REFERRED', 'RESOLVED'],
    to: 'VOID',
    refusal: 'A closed case must be reopened before it can be voided',
  },
};

/** The status that the entries, in recorded order, leave the case in. */
export function caseStatus(entries: readonly { readonly type: CaseEntryType }[]): CaseStatus {
  return lifecycleStatus(CASE_LIFECYCLE, 'OPEN', entries);
}

/** The entries an official may record on a case in its status; none once it is void. */
export function caseEntryTypes(status: CaseStatus): CaseEntryType[] {
  return status === 'VOID' ? [] : lifecycleEntryTypes(CASE_LIFECYCLE, status);
}

/** Whether an adjudication case in the status may link or unlink official records. */
export function caseLinksEditable(status: CaseStatus): boolean {
  return status !== 'CLOSED' && status !== 'VOID';
}

/** Whether an irregular shot case in the status may take more shot evidence. */
export function caseEvidenceAddable(status: CaseStatus): boolean {
  return status === 'OPEN' || status === 'REFERRED';
}
