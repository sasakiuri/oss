import { z } from 'zod';
import type { PublicationStatus } from '@sasakiuri/saika-protocol/v3';

import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { officialSigningEvidenceSchema, officialSigningRequestFields } from './officialSigning.schema';
import { wireCounter } from './wire.schema';
import { awardReview, awardReviewInput } from './bookAwardReview.schema';
import { resultScopeSchema } from './resultScope.schema';

export const RECORD_RESULT_BASES = ['QUALIFICATION_OR_ELIMINATION', 'FINAL', 'RECOGNIZED_NO_FINAL_TOTAL'] as const;

export const RECORD_CODES = [
  'WR',
  'QWR',
  'EWR',
  'EQWR',
  'WRJ',
  'QWRJ',
  'EWRJ',
  'EQWRJ',
  'OR',
  'EOR',
  'QOR',
  'EQOR',
] as const;

export const CHAMPIONSHIP_OFFICIAL_ROLES = [
  'TECHNICAL_DELEGATE',
  'RTS_JURY_CHAIR',
  'COMPETITION_JURY_CHAIR',
  'EQUIPMENT_CONTROL_JURY_CHAIR',
  'RANGE_JURY_CHAIR',
  'RTS_OFFICER',
  'RANGE_OFFICER',
  'ORGANIZING_COMMITTEE',
  'OTHER',
] as const;

const uuid = z.string().uuid();
const officialRole = z.enum(CHAMPIONSHIP_OFFICIAL_ROLES);
const recordCode = z.enum(RECORD_CODES);
const recordResultBasis = z.enum(RECORD_RESULT_BASES);
const official = z.object({
  appointmentId: uuid,
  role: officialRole,
  officialName: z.string().min(1),
  organization: z.string().nullable(),
  appointedAt: z.string().datetime(),
  officialActorId: uuid.nullable().optional(),
});
const eligibleRecordMember = z.object({
  participantId: z.string().min(1),
  playerName: z.string().min(1),
  familyName: z.string().min(1),
  nationCode: z.string().nullable(),
  gender: z.string().min(1),
  entryStatus: z.string().min(1),
  scoreX10: z.number().int().nonnegative(),
  classificationCode: z.string().nullable(),
  decisionCount: z.number().int().nonnegative(),
});
const eligibleResult = z.object({
  eventId: uuid,
  eventName: z.string().min(1),
  resultScope: resultScopeSchema,
  resultId: uuid,
  subjectKind: z.enum(['INDIVIDUAL', 'TEAM', 'MIXED_TEAM']),
  subjectId: z.string().min(1),
  subjectName: z.string().min(1),
  nationCode: z.string().nullable(),
  entryStatus: z.string().min(1),
  scoreX10: z.number().int().nonnegative(),
  snapshotRevision: z.string().regex(/^[a-f0-9]{64}$/),
  members: z.array(eligibleRecordMember).optional(),
});
const claimEntry = z.object({
  id: uuid,
  type: z.enum(['TD_CONFIRMED', 'SUBMITTED', 'TECHNICAL_COMMITTEE_VERIFIED', 'REJECTED', 'REOPENED', 'VOID']),
  statement: z.string().min(1),
  officialName: z.string().min(1),
  appointmentId: uuid.nullable(),
  reference: z.string().nullable(),
  recordedAt: z.string().datetime(),
});
const claim = z.object({
  id: uuid,
  championshipId: uuid,
  source: eligibleResult,
  code: recordCode,
  resultBasis: recordResultBasis,
  benchmarkScoreX10: z.number().int().nonnegative(),
  ruleReference: z.string().min(1),
  claimedBy: z.string().min(1),
  achievedAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  status: z.enum(['DRAFT', 'TD_CONFIRMED', 'SUBMITTED', 'VERIFIED', 'REJECTED', 'VOID']),
  sourceCurrent: z.boolean(),
  entries: z.array(claimEntry),
});
const signer = z.object({
  appointmentId: uuid,
  role: officialRole,
  officialName: z.string().min(1),
  officialActorId: uuid.nullable().optional(),
});
const signature = signer.extend({
  id: uuid,
  statement: z.string().min(1),
  signedAt: z.string().datetime(),
  signingEvidence: officialSigningEvidenceSchema.nullable().optional(),
});
const exportFormat = z.enum(['JSON', 'HTML', 'PDF']);
const publicationStatus = z.object({
  publicationId: uuid,
  statusRevision: wireCounter,
  currentStatus: z.enum(['CURRENT', 'REVIEW_REQUIRED', 'SUPERSEDED', 'WITHDRAWN']),
  confirmedAt: z.string().datetime(),
  headPublicationId: uuid.nullable(),
}) satisfies z.ZodType<PublicationStatus>;
export type ResultsBookPublicationStatus = z.infer<typeof publicationStatus>;

const awardFacts = z.object({
  id: uuid,
  occurredAt: z.string().datetime(),
  reference: z.string().trim().min(1).max(1000),
  action: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('PRESENTED'),
      sourceResultId: uuid.optional(),
      recipient: z.string().trim().min(1).max(500),
      award: z.string().trim().min(1).max(500),
    }),
    z.object({
      kind: z.literal('FOLLOW_UP'),
      presentationId: uuid,
      revisedBookId: uuid,
      disposition: z.string().trim().min(1).max(2000),
    }),
  ]),
});
const recordAward = awardFacts.extend({
  championshipId: uuid,
  bookId: uuid,
  recordedBy: z.string().trim().min(1).max(200).optional(),
});
const awardRecord = awardFacts.extend({
  recordedBy: z.string().min(1),
  recorderActorId: uuid.nullable(),
  recordedAt: z.string().datetime(),
});
export type RecordBookAwardInput = z.infer<typeof recordAward>;
export type BookAwardRecord = z.infer<typeof awardRecord>;

const transferFacts = z.object({
  id: uuid,
  transferId: uuid,
  exportId: uuid,
  event: z.enum(['DISPATCHED', 'RECEIVED', 'ADOPTED', 'CORRECTION_SENT']),
  recipientSystem: z.string().trim().min(1).max(500),
  reference: z.string().trim().min(1).max(1000),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  occurredAt: z.string().datetime(),
});
const recordTransfer = transferFacts.extend({
  championshipId: uuid,
  bookId: uuid,
  recordedBy: z.string().trim().min(1).max(200).optional(),
});
const transferEvent = transferFacts.extend({
  publicationStatus: publicationStatus.shape.currentStatus,
  statusRevision: wireCounter,
  headPublicationId: uuid.nullable(),
  recordedBy: z.string().min(1),
  recorderActorId: uuid.nullable(),
  recordedAt: z.string().datetime(),
});
export type RecordBookTransferInput = z.infer<typeof recordTransfer>;
export type BookTransferEvent = z.infer<typeof transferEvent>;
const exportAttempt = z.object({
  transferEvents: z.array(transferEvent).optional(),
  purpose: z.enum(['REVIEW', 'DISTRIBUTION', 'ARCHIVE']).optional(),
  id: uuid,
  format: exportFormat,
  startedAt: z.string().datetime(),
  status: z.enum(['UNCONFIRMED', 'FAILED', 'SUCCEEDED', 'CANCELLED']),
  error: z.string().nullable(),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
});
const pdfDigest = z.string().regex(/^[a-f0-9]{64}$/);
const pdfProof = z.object({
  sha256: pdfDigest,
  rendererDigest: pdfDigest,
  officialName: z.string(),
  statement: z.string(),
  preparedAt: z.string().datetime(),
  reviewSavedAt: z.string().datetime().nullable(),
});
const certificationInput = z.object({
  championshipId: uuid,
  bookId: uuid,
  officialName: z.string().trim().min(1).max(200),
  statement: z.string().trim().min(1).max(2000),
});
const withdrawalFacts = z.object({
  issuedBy: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(2000),
  evidenceReference: z.string().trim().min(1).max(1000),
});
const withdrawBook = withdrawalFacts.extend({
  championshipId: uuid,
  bookId: uuid,
  recordedBy: z.string().trim().max(200).optional(),
});
const withdrawalRecord = withdrawalFacts.extend({
  recordedBy: z.string().min(1),
  recorderActorId: uuid.nullable(),
  recordedAt: z.string().datetime(),
});
export type WithdrawBookInput = z.infer<typeof withdrawBook>;
export type ResultsBookWithdrawal = z.infer<typeof withdrawalRecord>;

const correctionNoticeFacts = z.object({
  id: uuid,
  audience: z.string().trim().min(1).max(500),
  noticeReference: z.string().trim().min(1).max(1000),
  recoveryLimits: z.string().trim().min(1).max(2000),
  notifiedAt: z.string().datetime(),
});
const recordCorrectionNotice = correctionNoticeFacts.extend({
  championshipId: uuid,
  bookId: uuid,
  recordedBy: z.string().trim().max(200).optional(),
});
const correctionNotice = correctionNoticeFacts.extend({
  recordedBy: z.string().min(1),
  recorderActorId: uuid.nullable(),
  recordedAt: z.string().datetime(),
});
export type RecordBookCorrectionNoticeInput = z.infer<typeof recordCorrectionNotice>;
export type BookCorrectionNotice = z.infer<typeof correctionNotice>;

const book = z.object({
  publicationStatus: publicationStatus.shape.currentStatus.nullable().optional(),
  awards: z.array(awardRecord).optional(),
  correctionNotices: z.array(correctionNotice).optional(),
  withdrawal: withdrawalRecord.nullable().optional(),
  pdfProof: pdfProof.nullable().optional(),
  exports: z.array(exportAttempt),
  id: uuid,
  championshipId: uuid,
  versionNumber: z.number().int().positive(),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  findings: z.array(z.string()),
  requiredSigners: z.array(signer),
  signerAppointmentsCurrent: z.boolean(),
  signatures: z.array(signature),
  createdBy: z.string().min(1),
  createdAt: z.string().datetime(),
  status: z.enum(['DRAFT', 'CERTIFIED', 'WITHDRAWN']),
  finalizedAt: z.string().datetime().nullable(),
});
const workspace = z.object({
  currentBookId: uuid.nullable(),
  officials: z.array(official),
  eligibleRecordResults: z.array(eligibleResult),
  recordClaims: z.array(claim),
  books: z.array(book),
});
const bookExport = z.discriminatedUnion('status', [
  z.object({ status: z.literal('CANCELLED') }),
  z.object({
    status: z.literal('COMPLETED'),
    path: z.string().min(1),
    fileName: z.string().min(1),
    sizeBytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
]);

export type ResultsBookExportAttempt = z.infer<typeof exportAttempt>;
export type ResultsBookWorkspaceDto = z.infer<typeof workspace>;
export type ChampionshipOfficialRoleDto = z.infer<typeof officialRole>;
export type RecordCodeDto = z.infer<typeof recordCode>;
export type RecordResultBasisDto = z.infer<typeof recordResultBasis>;
export type ResultsBookDto = z.infer<typeof book>;

export const resultsBooksContract = defineContract('resultsBooks', {
  getPublicationStatus: query(z.object({ bookId: uuid }), queryResponseSchema(publicationStatus)),
  reviewAward: query(awardReviewInput, queryResponseSchema(awardReview)),
  getWorkspace: query(z.object({ championshipId: uuid }), queryResponseSchema(workspace)),
  appointOfficial: command(
    z.object({
      championshipId: uuid,
      role: officialRole,
      officialName: z.string().trim().min(1).max(200),
      organization: z.string().trim().min(1).max(200).optional(),
      statement: z.string().trim().min(1).max(2000),
      recordedBy: z.string().trim().min(1).max(200),
      officialActorId: uuid.optional(),
    }),
    commandDataResponseSchema(workspace),
  ),
  revokeOfficial: command(
    z.object({
      championshipId: uuid,
      appointmentId: uuid,
      statement: z.string().trim().min(1).max(2000),
      recordedBy: z.string().trim().min(1).max(200),
    }),
    commandDataResponseSchema(workspace),
  ),
  createRecordClaim: command(
    z.object({
      championshipId: uuid,
      resultId: uuid,
      resultScope: resultScopeSchema,
      code: recordCode,
      resultBasis: recordResultBasis,
      benchmarkScoreX10: z.number().int().nonnegative(),
      olympicGamesConfirmed: z.boolean().default(false),
      claimedBy: z.string().trim().min(1).max(200),
      achievedAt: z.string().datetime(),
    }),
    commandDataResponseSchema(workspace),
  ),
  appendRecordClaimEntry: command(
    z.object({
      championshipId: uuid,
      claimId: uuid,
      type: z.enum(['TD_CONFIRMED', 'SUBMITTED', 'TECHNICAL_COMMITTEE_VERIFIED', 'REJECTED', 'REOPENED', 'VOID']),
      statement: z.string().trim().min(1).max(5000),
      officialName: z.string().trim().min(1).max(200),
      appointmentId: uuid.optional(),
      reference: z.string().trim().min(1).max(1000).optional(),
    }),
    commandDataResponseSchema(workspace),
  ),
  generateBook: command(
    z.object({ championshipId: uuid, createdBy: z.string().trim().min(1).max(200) }),
    commandDataResponseSchema(workspace),
  ),
  signBook: command(
    z.object({
      ...officialSigningRequestFields,
      championshipId: uuid,
      bookId: uuid,
      appointmentId: uuid,
      statement: z.string().trim().min(1).max(2000),
    }),
    commandDataResponseSchema(workspace),
  ),
  prepareBookPdf: command(certificationInput, commandDataResponseSchema(workspace)),
  recordAward: command(recordAward, commandDataResponseSchema(workspace)),
  recordTransferEvent: command(recordTransfer, commandDataResponseSchema(workspace)),
  recordCorrectionNotice: command(recordCorrectionNotice, commandDataResponseSchema(workspace)),
  withdrawBook: command(withdrawBook, commandDataResponseSchema(workspace)),
  finalizeBook: command(certificationInput.extend({ pdfSha256: pdfDigest }), commandDataResponseSchema(workspace)),
  exportArchivedBook: command(z.object({ bookId: uuid, format: exportFormat }), commandDataResponseSchema(bookExport)),
  exportBook: command(
    z.object({ bookId: uuid, format: exportFormat.optional() }),
    commandDataResponseSchema(bookExport),
  ),
});
