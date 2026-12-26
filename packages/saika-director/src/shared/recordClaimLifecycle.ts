// SPDX-License-Identifier: Apache-2.0
import type { ResultsBookWorkspaceDto } from './ipc/contracts';
import type { Lifecycle } from './procedureLifecycle';

type Claim = ResultsBookWorkspaceDto['recordClaims'][number];
export type RecordClaimStatus = Claim['status'];
export type RecordClaimEntryType = Claim['entries'][number]['type'];

/** Entries in display order. A verified claim may only be voided with evidence of correction or withdrawal. */
export const RECORD_CLAIM_LIFECYCLE: Lifecycle<RecordClaimEntryType, RecordClaimStatus> = {
  TD_CONFIRMED: { from: ['DRAFT'], to: 'TD_CONFIRMED', refusal: 'Only a draft claim can be confirmed by a TD' },
  SUBMITTED: { from: ['TD_CONFIRMED'], to: 'SUBMITTED', refusal: 'TD confirmation is required before submission' },
  TECHNICAL_COMMITTEE_VERIFIED: {
    from: ['SUBMITTED'],
    to: 'VERIFIED',
    refusal: 'Only a submitted record claim can be verified',
  },
  REJECTED: { from: ['SUBMITTED'], to: 'REJECTED', refusal: 'Only a submitted record claim can be rejected' },
  REOPENED: { from: ['REJECTED'], to: 'DRAFT', refusal: 'Only a rejected record claim can be reopened' },
  VOID: { from: ['DRAFT', 'TD_CONFIRMED', 'SUBMITTED', 'VERIFIED', 'REJECTED'], to: 'VOID' },
};
