// SPDX-License-Identifier: Apache-2.0
import { CASE_LIFECYCLE, type CaseEntryType, type CaseStatus } from '@/shared/caseLifecycle';
import { lifecycleAllows } from '@/shared/procedureLifecycle';

/** Throws when a case in `status` cannot take a `next` entry; `noun` names the case in the void message. */
export function assertCaseTransition(status: CaseStatus, next: CaseEntryType, noun: string): void {
  if (status === 'VOID') throw new Error(`A void ${noun} cannot be changed`);
  if (!lifecycleAllows(CASE_LIFECYCLE, status, next)) throw new Error(CASE_LIFECYCLE[next].refusal);
}
