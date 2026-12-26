// SPDX-License-Identifier: Apache-2.0
import type { AppendQualificationMalfunctionEntryPayload, QualificationMalfunctionCaseDto } from './ipc/contracts';
import { lifecycleEntryTypes, type Lifecycle } from './procedureLifecycle';

type EntryType = AppendQualificationMalfunctionEntryPayload['type'];
type Status = QualificationMalfunctionCaseDto['status'];

/**
 * The Qualification malfunction case lifecycle by case status. The event's malfunction policy narrows it further:
 * only an allowable malfunction enters repair, and only a policy that lets the Jury extend repair offers an extension.
 */
export const QUALIFICATION_MALFUNCTION_LIFECYCLE: Lifecycle<EntryType, Status> = {
  NOTE: { from: 'ANY', to: null },
  INSPECTION_RECORDED: {
    from: ['OPEN', 'INSPECTED'],
    to: 'INSPECTED',
    refusal: 'Inspection must be recorded before classification',
  },
  CLASSIFIED: {
    from: ['INSPECTED', 'CLASSIFIED'],
    to: 'CLASSIFIED',
    refusal: 'Classification requires a recorded inspection',
  },
  REPAIR_STARTED: { from: ['CLASSIFIED'], to: 'REPAIRING', refusal: 'Repair may start only after classification' },
  REPAIR_EXTENDED: { from: ['REPAIRING'], to: 'REPAIRING', refusal: 'Only an active repair may be extended' },
  REPAIR_COMPLETED: { from: ['REPAIRING'], to: 'REPAIRED', refusal: 'Only an active repair may be completed' },
  REMEDY_AUTHORIZED: {
    from: ['CLASSIFIED', 'REPAIRED', 'RECOVERY_AUTHORIZED'],
    to: 'RECOVERY_AUTHORIZED',
    refusal: 'Classification is required before authorizing a remedy',
  },
  EXECUTION_RECORDED: {
    from: ['RECOVERY_AUTHORIZED'],
    to: 'EXECUTED',
    refusal: 'A remedy must be authorized before recording execution',
  },
  SCORE_SETTLED: {
    from: ['EXECUTED'],
    to: 'SETTLED',
    refusal: 'Recovery execution must be recorded before score settlement',
  },
  SCORE_REOPENED: { from: ['SETTLED', 'COMPLETED'], to: 'EXECUTED', refusal: 'Only settled scoring may be reopened' },
  COMPLETED: {
    from: ['SETTLED'],
    to: 'COMPLETED',
    refusal: 'Score settlement is required before completing the case',
  },
  VOID: { from: 'ANY', to: 'VOID' },
};

/**
 * The entries an official may append to a case in its status, under its malfunction policy; none once it is void.
 * Reopened scoring is recorded by the score application, not offered here.
 */
export function qualificationMalfunctionEntryTypes(
  status: Status,
  policy: { readonly allowable: boolean; readonly juryMayExtendRepair: boolean },
): EntryType[] {
  if (status === 'VOID') return [];
  return lifecycleEntryTypes(QUALIFICATION_MALFUNCTION_LIFECYCLE, status).filter(
    (type) =>
      type !== 'SCORE_REOPENED' &&
      (type !== 'REPAIR_STARTED' || policy.allowable) &&
      (type !== 'REPAIR_EXTENDED' || policy.juryMayExtendRepair),
  );
}
