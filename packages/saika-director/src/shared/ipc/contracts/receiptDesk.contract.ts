// SPDX-License-Identifier: Apache-2.0
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { z } from 'zod';

import type * as v3 from '@sasakiuri/saika-protocol/v3';

import { filedRosterRuling } from './teamRosterRequest.schema';
import {
  readsWire,
  wireCounter as revision,
  wireDigest,
  wireEvidenceRef as evidence,
  wireEvidenceRefs as evidenceRefs,
  wireId as id,
  wirePositiveCounter,
  wireRuleRef as ruleClause,
  wireScope as scope,
  wireSourceLocalTime as sourceLocalTime,
  wireTemporalEvidence as time,
  wireTimestamp as timestamp,
  wireValues,
  writesWire,
} from './wire.schema';
import { sha256HexSchema } from './primitives.schema';

export const receiptDeskId = id;
export const DESK_PAGE_SIZE = 8;
export const receiptDeskContext = z.object({
  origin: z.url(),
  profileId: id.optional(),
  workspaceId: id,
  meetId: id,
  principalId: id,
  serverPublicKeySha256: sha256HexSchema.optional(),
});
export const caseKinds = wireValues<v3.ProcedureCaseKind>()([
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
]);
const text = z.string().min(1).max(2000);
export const acceptedCaseWithdrawal = readsWire<v3.AcceptedCaseWithdrawal>()(
  z.object({ requestId: id, partyId: id, ruleRef: ruleClause }),
);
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
  medium: z.enum(wireValues<v3.ReceiptMedium>()(['ORAL', 'PAPER', 'ELECTRONIC', 'UNKNOWN'])),
  sourceReceiptNumber: z.string().min(1).max(200).nullable(),
  facts: text,
  requestedRelief: text.nullable(),
  evidenceRefs,
});
export const receiptPayload = writesWire<v3.RecordCaseReceiptCommand['payload']>()(
  facts.extend({ receiptEvidence: time }),
);
const receiptCommand = z.object({ commandId: id, expiresAt: timestamp, payload: receiptPayload });
export const caseHandover = readsWire<v3.CaseHandover>()(
  z.object({
    referralId: id,
    responsiblePersonId: id,
    nextAction: text,
    outstandingObligations: z.array(text).max(64),
    acceptanceEvidence: z.array(evidence).min(1).max(64),
    notificationEvidence: z.array(evidence).min(1).max(64),
  }),
);
const deskCase = facts.extend({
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
  admissibility: z.enum(
    wireValues<v3.CaseAdmissibility>()(['UNDECIDED', 'ADMISSIBLE', 'INADMISSIBLE', 'WITHDRAWAL_RECORDED']),
  ),
  lifecycle: z.enum(
    wireValues<v3.CaseLifecycle>()(['OPEN', 'ROUTED', 'DELIBERATING', 'DECIDED', 'REFERRED', 'CLOSED']),
  ),
});
export const deskReceipt = readsWire<v3.ProcedureCase>()(deskCase);
export const originalReceipt = deskReceipt
  .omit({ referral: true, closureRecord: true })
  .extend({
    caseRevision: z.literal('1'),
    caseDigest: wireDigest,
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
export const submissionKinds = wireValues<v3.RecordPartySubmissionCommand['payload']['submissionKind']>()([
  'STATEMENT',
  'EVIDENCE',
  'RESPONSE',
  'WITHDRAWAL_REQUEST',
  'TRANSLATION',
]);
const translation = readsWire<v3.TranslationMetadata>()(
  z.object({
    originalDigest: wireDigest,
    sourceLanguage: z.string().min(1).max(120).regex(/\S/),
    targetLanguage: z.string().min(1).max(120).regex(/\S/),
    translatorPersonId: id,
    translationRevision: wirePositiveCounter,
    confirmation: z.enum(wireValues<v3.TranslationMetadata['confirmation']>()(['UNCONFIRMED', 'CONFIRMED'])),
  }),
);
const submissionFacts = z.object({
  caseId: id,
  partyId: id,
  text,
  evidenceRefs,
  received: time,
});
const kind = z.enum(['STATEMENT', 'EVIDENCE', 'WITHDRAWAL_REQUEST']);
const hearingText = text.regex(/\S/);
const response = submissionFacts.extend({
  submissionKind: z.literal('RESPONSE'),
  hearing: readsWire<v3.PartyHearingRecord>()(
    z.object({
      heldAt: timestamp,
      ruleRef: ruleClause,
      mode: z.enum(wireValues<v3.PartyHearingRecord['mode']>()(['WRITTEN', 'ORAL'])),
      disposition: z.enum(wireValues<v3.PartyHearingRecord['disposition']>()(['RESPONDED', 'EXPRESSLY_DECLINED'])),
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
    }),
  ).optional(),
});
const ordinary = submissionFacts.extend({ submissionKind: kind });
const translated = submissionFacts.extend({ submissionKind: z.literal('TRANSLATION'), translation });
const pending = z.object({ expectedCaseRevision: revision });
export const partyPayload = writesWire<v3.RecordPartySubmissionCommand['payload']>()(
  z.discriminatedUnion('submissionKind', [
    ordinary.extend(pending.shape),
    response.extend(pending.shape),
    translated.extend(pending.shape),
  ]),
);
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
  documentDigest: wireDigest,
  summary: text,
});
const historyEntry = z.object({
  revision,
  recordDigest: wireDigest,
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
    documentDigest: wireDigest,
    originalReceiptDigest: wireDigest,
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
