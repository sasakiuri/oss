// SPDX-License-Identifier: Apache-2.0
import {
  deskReceipt,
  receiptDeskContract,
  receiptSummary,
  type DeskReceipt,
  type DeskReceiptSummary,
  type DeskSession,
  type RosterCaseReview,
} from '@/shared/ipc/contracts/receiptDesk.contract';
import { ok } from '../../../../../helpers/renderer/serviceResponses';

export const id = '11111111-1111-4111-8111-111111111111';
export const context = { origin: 'https://desk.test', workspaceId: id, meetId: id, principalId: id };

export function deskSession(mode: DeskSession['mode'], overrides: Partial<DeskSession> = {}): DeskSession {
  const session = {
    context,
    mode,
    profileId: id,
    expiresAt: new Date(Date.now() + 90000).toISOString(),
    canReceive: mode === 'ACTIVE',
    canLinkAppeal: mode === 'ACTIVE',
    canRecordSubmission: mode === 'ACTIVE',
    ...overrides,
  };
  receiptDeskContract.procedures.connect.output.parse(ok(session));
  return session;
}

export function summary(receiptNumber: string, caseId = receiptNumber): DeskReceiptSummary {
  return receiptSummary.parse({
    caseId,
    receiptNumber,
    caseKind: 'OTHER',
    enteredAt: '2026-12-01T09:00:00Z',
  } satisfies DeskReceiptSummary);
}

export function receipt(overrides: Partial<DeskReceipt> = {}): DeskReceipt {
  return deskReceipt.parse({
    ...summary(id),
    caseRevision: '1',
    facts: 'Paper filing',
    lifecycle: 'OPEN',
    admissibility: 'UNDECIDED',
    scope: { coverage: 'MEET', meetId: id, eventIds: [], roundIds: [], attemptIds: [], cellIds: [] },
    received: {
      occurredAt: null,
      recordedAt: '2026-12-01T09:00:00Z',
      basis: 'UNKNOWN',
      uncertaintyMs: null,
      evidenceRefs: [],
    },
    reportedByRef: null,
    reporterDescription: null,
    representation: null,
    receivedByPersonId: null,
    incidentTime: null,
    reportedTime: null,
    synchronizedAt: null,
    language: null,
    medium: 'PAPER',
    sourceReceiptNumber: null,
    requestedRelief: null,
    evidenceRefs: [],
    enteredByPrincipalId: id,
    enteredByPersonId: null,
    ...overrides,
  } satisfies DeskReceipt);
}

export const eligibilityCaseId = '22222222-2222-4222-8222-222222222222';
export function rosterReview(receiptNumber: string): RosterCaseReview {
  const review: RosterCaseReview = {
    caseId: eligibilityCaseId,
    receiptNumber,
    caseRevision: '2',
    lifecycle: 'OPEN',
    admissibility: 'UNDECIDED',
    documentDigest: 'sha256:' + 'a'.repeat(64),
    originalReceiptDigest: 'sha256:' + 'b'.repeat(64),
    evidenceEntryId: null,
    checkedAt: '2026-12-16T10:00:00.000Z',
    decisionHeadId: null,
  };
  receiptDeskContract.procedures.reviewRosterCase.output.parse(ok(review));
  return review;
}
