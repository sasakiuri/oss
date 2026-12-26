// SPDX-License-Identifier: Apache-2.0
import {
  TARGET_EXAMINATION_ENTRY_TYPES,
  type TARGET_EXAMINATION_STATUSES,
} from './ipc/contracts/targetExaminations.contract';

type EntryType = (typeof TARGET_EXAMINATION_ENTRY_TYPES)[number];
type Status = (typeof TARGET_EXAMINATION_STATUSES)[number];

/** The status and evidence hold that a target examination's entries leave it in. */
export interface TargetExaminationEntryState {
  readonly status: Status;
  readonly evidenceHoldActive: boolean;
}

/** The rule reference recorded with a hold release that names none. */
export const HOLD_RELEASE_RULE_REFERENCE = 'ISSF 6.10.8.3';

/**
 * Why an examination in the status cannot be changed, or null when it can. A void examination takes nothing; a closed
 * one takes only what `closedAllowed` permits (reopening, voiding or a scope link).
 */
export function targetExaminationChangeRefusal(status: Status, closedAllowed: boolean): string | null {
  if (status === 'VOID') return 'A voided target examination cannot be changed';
  if (status === 'CLOSED' && !closedAllowed) {
    return 'A closed target examination must be reopened before it can be changed';
  }
  return null;
}

/** Why an entry of the type may not follow the examination state, or null when it may. */
export function targetExaminationEntryRefusal(state: TargetExaminationEntryState, type: EntryType): string | null {
  const changeRefusal = targetExaminationChangeRefusal(state.status, type === 'REOPENED' || type === 'VOID');
  if (changeRefusal) return changeRefusal;
  switch (type) {
    case 'HOLD_RELEASED':
      return state.evidenceHoldActive ? null : 'The evidence hold has already been released';
    case 'HOLD_REINSTATED':
      return state.evidenceHoldActive ? 'The evidence hold is already active' : null;
    case 'CLOSED':
      return state.evidenceHoldActive ? 'Release the evidence hold before closing the examination' : null;
    case 'REOPENED':
      return state.status === 'CLOSED' ? null : 'Only a closed target examination can be reopened';
    case 'NOTE':
    case 'DECISION':
    case 'VOID':
      return null;
  }
}

/** The entries an official may record on an examination in the state, in the contract's order. */
export function targetExaminationEntryTypes(state: TargetExaminationEntryState): EntryType[] {
  return TARGET_EXAMINATION_ENTRY_TYPES.filter((type) => targetExaminationEntryRefusal(state, type) === null);
}

/** Whether evidence may be added to, or a file imported for, an examination in the status. */
export function targetExaminationEvidenceOpen(status: Status): boolean {
  return targetExaminationChangeRefusal(status, false) === null;
}
