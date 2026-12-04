// SPDX-License-Identifier: MIT
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { z } from 'zod';

import { filedRosterRuling } from './teamRosterRequest.schema';
import { counterSchema as revision } from './counter.schema';

export const receiptDeskId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const id = receiptDeskId;
export const receiptDeskContext = z.object({
  origin: z.url(),
  profileId: id.optional(),
  workspaceId: id,
  meetId: id,
  principalId: id,
  serverPublicKeySha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export const caseKinds = [
  'SCORE_PROTEST',
  'EST_COMPLAINT',
  'FINAL_EST_COMPLAINT',
  'GENERAL_PROTEST',
  'APPEAL',
  'RECONSIDERATION',
  'UNPROVIDED_MATTER',
  'SCHEDULE_VARIATION',
  'ELIGIBILITY',
  'EQUIPMENT_FINDING',
  'EMERGENCY',
  'CLASSIFICATION_REFERRAL',
  'SAFEGUARDING_REFERRAL',
  'AUTHORITY_CONFLICT',
  'OTHER',
] as const;
export const evidenceKinds = [
  'DOCUMENT',
  'SOURCE_SNAPSHOT',
  'OPERATOR_RECORD',
  'DEVICE_RECORD',
  'SIGNED_MINUTES',
  'NOTICE_PROOF',
  'RULE_EXTRACT',
  'PHYSICAL_CUSTODY',
  'EXTERNAL_DECISION',
] as const;
const evidence = z.object({ kind: z.enum(evidenceKinds), digest: z.string().regex(/^sha256:[0-9a-f]{64}$/) });
const text = z.string().min(1).max(2000);
const timestamp = z.iso.datetime();
export const timeEvidenceBases = ['OFFICIAL_ATTESTATION', 'DEVICE', 'DOCUMENT', 'RECEIPT', 'UNKNOWN'] as const;
const sourceLocalTime = z.object({
  localTime: z.string().min(1),
  timeZone: z.string().min(1).max(100),
  offset: z.string().min(1),
});
const ruleClause = z.object({
  documentId: id,
  documentDigest: evidence.shape.digest,
  edition: z.string().min(1).max(100),
  clause: z.string().min(1).max(100),
  applicabilityId: id,
  verification: z.enum(['TEXT_VERIFIED', 'EVENT_ADOPTED']),
});
export const acceptedCaseWithdrawal = z.object({ requestId: id, partyId: id, ruleRef: ruleClause });
const resolvedCase = z.object({
  closure: z.enum(['RESOLVED', 'INADMISSIBLE']),
  reason: text,
  closedByPersonId: id,
  closedAt: timestamp,
  decisionId: id,
  decisionRevision: revision,
  statusRevision: revision,
  applicationBarrierId: id,
  applicationReceiptIds: z.array(id).min(1).max(256),
  noticeIds: z.array(id).min(1).max(1000),
});
const time = z.object({
  occurredSource: sourceLocalTime.optional(),
  recordedSource: sourceLocalTime.optional(),
  occurredAt: timestamp.nullable(),
  recordedAt: timestamp,
  uncertaintyMs: revision.nullable(),
  basis: z.enum(timeEvidenceBases),
  evidenceRefs: z.array(evidence).max(64),
});
const scope = z.object({
  meetId: id,
  coverage: z.enum(['MEET', 'EVENTS', 'ROUNDS', 'TARGETS']),
  eventIds: z.array(id).max(256),
  roundIds: z.array(id).max(256),
  attemptIds: z.array(id).max(10000),
  cellIds: z.array(id).max(256),
});
const facts = z.object({
  caseId: id,
  caseKind: z.enum(caseKinds),
  appealedDecisionId: id.optional(),
  scope,
  reportedByRef: id.nullable(),
  reporterDescription: text.nullable(),
  representation: z.object({ representativeRef: id.nullable(), relationship: text }).nullable(),
  receivedByPersonId: id.nullable(),
  incidentTime: time.nullable(),
  reportedTime: time.nullable(),
  synchronizedAt: timestamp.nullable(),
  synchronizedSource: sourceLocalTime.optional(),
  language: z.string().min(1).max(120).nullable(),
  medium: z.enum(['ORAL', 'PAPER', 'ELECTRONIC', 'UNKNOWN']),
  sourceReceiptNumber: z.string().min(1).max(200).nullable(),
  facts: text,
  requestedRelief: text.nullable(),
  evidenceRefs: z.array(evidence).max(64),
});
export const receiptPayload = facts.extend({ receiptEvidence: time });
const receiptCommand = z.object({ commandId: id, expiresAt: timestamp, payload: receiptPayload });
export const caseHandover = z.object({
  referralId: id,
  responsiblePersonId: id,
  nextAction: text,
  outstandingObligations: z.array(text).max(64),
  acceptanceEvidence: z.array(evidence).min(1).max(64),
  notificationEvidence: z.array(evidence).min(1).max(64),
});
export const deskReceipt = facts.extend({
  relatedCaseIds: z.array(id).max(1000).optional(),
  decisionHeadId: id.nullable().optional(),
  referral: z
    .object({
      referralId: id,
      authorityName: z.string().min(1).max(200),
      reason: text,
      referredByPersonId: id,
      referredAt: timestamp,
      caseRevision: revision,
    })
    .optional(),
  closureRecord: z
    .discriminatedUnion('closure', [
      z.object({
        closure: z.enum(['REFERRED', 'CLOSED_UNRESOLVED']),
        reason: text,
        closedByPersonId: id,
        closedAt: timestamp,
        handover: caseHandover,
      }),
      resolvedCase,
      resolvedCase.extend({ closure: z.literal('WITHDRAWAL_ACCEPTED'), acceptedWithdrawal: acceptedCaseWithdrawal }),
    ])
    .optional(),
  received: time,
  caseRevision: revision,
  enteredAt: timestamp,
  enteredByPrincipalId: id,
  enteredByPersonId: id.nullable(),
  receiptNumber: id,
  admissibility: z.enum(['UNDECIDED', 'ADMISSIBLE', 'INADMISSIBLE', 'WITHDRAWAL_RECORDED']),
  lifecycle: z.enum(['OPEN', 'ROUTED', 'DELIBERATING', 'DECIDED', 'REFERRED', 'CLOSED']),
});
export const originalReceipt = deskReceipt
  .omit({ referral: true, closureRecord: true })
  .extend({
    caseRevision: z.literal('1'),
    caseDigest: evidence.shape.digest,
    lifecycle: z.literal('OPEN'),
    admissibility: z.literal('UNDECIDED'),
    decisionHeadId: z.null(),
    relatedCaseIds: z.array(id).length(0),
  })
  .strict();
const session = z.object({
  context: receiptDeskContext,
  expiresAt: timestamp,
  profileId: z.string(),
  mode: z.enum(['ACTIVE', 'REPLAY', 'RECOVERY']),
  canReceive: z.boolean(),
  canLinkAppeal: z.boolean(),
  canRecordSubmission: z.boolean(),
});
export const receiptSummary = deskReceipt.pick({ caseId: true, receiptNumber: true, caseKind: true, enteredAt: true });
const page = z.object({ items: z.array(receiptSummary), next: id.nullable() });
export type DeskReceiptSummary = z.infer<typeof receiptSummary>;
export type DeskContext = z.infer<typeof receiptDeskContext>;
export type DeskSession = z.infer<typeof session>;
export type DeskReceipt = z.infer<typeof deskReceipt>;
export type DeskReceiptPayload = z.infer<typeof receiptPayload>;
export type DeskReceiptCommand = z.infer<typeof receiptCommand>;
export const submissionKinds = ['STATEMENT', 'EVIDENCE', 'RESPONSE', 'WITHDRAWAL_REQUEST', 'TRANSLATION'] as const;
const translation = z.object({
  originalDigest: evidence.shape.digest,
  sourceLanguage: z.string().min(1).max(120).regex(/\S/),
  targetLanguage: z.string().min(1).max(120).regex(/\S/),
  translatorPersonId: id,
  translationRevision: revision.refine((value) => value !== '0'),
  confirmation: z.enum(['UNCONFIRMED', 'CONFIRMED']),
});
const submissionFacts = z.object({
  caseId: id,
  partyId: id,
  text,
  evidenceRefs: z.array(evidence).max(64),
  received: time,
});
const kind = z.enum(['STATEMENT', 'EVIDENCE', 'WITHDRAWAL_REQUEST']);
const hearingText = text.regex(/\S/);
const response = submissionFacts.extend({
  submissionKind: z.literal('RESPONSE'),
  hearing: z
    .object({
      heldAt: timestamp,
      ruleRef: ruleClause,
      mode: z.enum(['WRITTEN', 'ORAL']),
      disposition: z.enum(['RESPONDED', 'EXPRESSLY_DECLINED']),
      informationDisclosed: hearingText,
      opportunityGiven: hearingText,
      accessRefusals: z
        .array(
          z.object({
            material: hearingText,
            reason: hearingText,
            authorizedByPersonId: id,
            ruleRef: ruleClause,
          }),
        )
        .max(64),
    })
    .optional(),
});
const ordinary = submissionFacts.extend({ submissionKind: kind });
const translated = submissionFacts.extend({ submissionKind: z.literal('TRANSLATION'), translation });
const pending = z.object({ expectedCaseRevision: revision });
export const partyPayload = z.discriminatedUnion('submissionKind', [
  ordinary.extend(pending.shape),
  response.extend(pending.shape),
  translated.extend(pending.shape),
]);
const partyCommand = z.object({ commandId: id, expiresAt: timestamp, payload: partyPayload });
const provenance = z.object({
  entryId: id,
  workspaceId: id,
  recordedByPrincipalId: id,
  recordedByPersonId: id.nullable(),
  enteredAt: timestamp,
});
const partyProvenance = provenance.extend({ operation: z.literal('RecordPartySubmission') });
export const partyRecord = z.discriminatedUnion('submissionKind', [
  ordinary.extend(partyProvenance.shape),
  response.extend(partyProvenance.shape),
  translated.extend(partyProvenance.shape),
]);
export const externalDecisionEvidence = provenance.extend({
  operation: z.literal('RecordExternalDecisionEvidence'),
  caseId: id,
  claimedDeciders: z.array(id).min(1).max(32),
  claimedDecisionTime: time,
  documentDigest: evidence.shape.digest,
  summary: text,
});
const historyEntry = z.object({
  revision,
  recordDigest: evidence.shape.digest,
  record: z.union([partyRecord, externalDecisionEvidence]),
});
const partyPage = z.object({ items: z.array(historyEntry), next: id.nullable() });
const partyResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('RECORDED'), entryId: id }),
  z.object({ status: z.literal('REVISION_CHANGED') }),
  z.object({ status: z.literal('EXPIRED') }),
]);
export type PartyCommand = z.infer<typeof partyCommand>;
export type ReceiptHistoryEntry = z.infer<typeof historyEntry>;
export type PartyResult = z.infer<typeof partyResult>;
const rosterCaseReview = deskReceipt
  .pick({
    caseId: true,
    receiptNumber: true,
    caseRevision: true,
    lifecycle: true,
    admissibility: true,
    decisionHeadId: true,
    closureRecord: true,
  })
  .extend({
    documentDigest: evidence.shape.digest,
    originalReceiptDigest: evidence.shape.digest,
    evidenceEntryId: id.nullable(),
    checkedAt: timestamp,
  });
export type RosterCaseReview = z.infer<typeof rosterCaseReview>;
export const receiptDeskContract = defineContract('receiptDesk', {
  fileApprovedRoster: command(
    z.object({ context: receiptDeskContext, localCaseId: id, centralCaseId: id, evidenceEntryId: id.nullable() }),
    commandDataResponseSchema(filedRosterRuling),
  ),
  reviewRosterCase: query(
    z.object({ context: receiptDeskContext, localCaseId: id, centralCaseId: id, evidenceEntryId: id.nullable() }),
    queryResponseSchema(rosterCaseReview),
  ),
  history: query(
    z.object({ context: receiptDeskContext, caseId: id, after: id.nullable() }),
    queryResponseSchema(partyPage),
  ),
  recordSubmission: command(
    z.object({ context: receiptDeskContext, submission: partyCommand }),
    commandDataResponseSchema(partyResult),
  ),
  connect: query(z.void(), queryResponseSchema(session)),
  list: query(z.object({ context: receiptDeskContext, after: id.nullable() }), queryResponseSchema(page)),
  get: query(z.object({ context: receiptDeskContext, caseId: id }), queryResponseSchema(deskReceipt)),
  original: query(z.object({ context: receiptDeskContext, caseId: id }), queryResponseSchema(originalReceipt)),
  receive: command(receiptCommand.extend({ context: receiptDeskContext }), commandDataResponseSchema(id)),
});
