// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

/** Entry types of a case that officials refer, resolve, reopen, close or void. */
export const CASE_ENTRY_TYPES = ['NOTE', 'REFERRED', 'RESOLVED', 'REOPENED', 'CLOSED', 'VOID'] as const;

/** Statuses those entries leave a case in. */
export const CASE_STATUSES = ['OPEN', 'REFERRED', 'RESOLVED', 'CLOSED', 'VOID'] as const;

/** The statement, official and rule reference of a recorded case entry, as main returns them. */
export const recordedCaseEntryFields = {
  statement: z.string().min(1),
  officialName: z.string().min(1),
  ruleReference: z.string().min(1).nullable(),
};

/** The statement, official and rule reference an official enters for a new case entry. */
export const caseEntryInputFields = {
  statement: z.string().trim().min(1).max(5000),
  officialName: z.string().trim().min(1).max(200),
  ruleReference: z.string().trim().min(1).max(500).optional(),
};
