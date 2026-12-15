import { z } from 'zod';

import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';

import { participantEntryStatusSchema } from './championship.contract';
import { officialSigningEvidenceSchema, officialSigningRequestFields } from './officialSigning.schema';
import { resultScopeSchema } from './resultScope.schema';
import { CLASSIFICATION_CODES } from './athleteSanctions.contract';
import { uuidSchema, sha256HexSchema as revisionSchema } from './primitives.schema';

/** How many shots of a result the stored evidence covers. */
export const resultEvidenceSummarySchema = z.object({
  expectedShots: z.number().int().nonnegative(),
  linkedShots: z.number().int().nonnegative(),
  independentDecimalShots: z.number().int().nonnegative(),
  innerTenClassifiedShots: z.number().int().nonnegative(),
  scoreConflicts: z.number().int().nonnegative(),
});

export const RESULT_COMPARISON_STATUSES = ['MATCHED', 'MISMATCH', 'UNAVAILABLE'] as const;

export const RESULT_EVIDENCE_SOURCES = ['TARGET_PRINTOUT', 'INDEPENDENT_MEMORY', 'OTHER'] as const;

const evidenceSourceSchema = z.enum(RESULT_EVIDENCE_SOURCES);
const comparisonStatusSchema = z.enum(RESULT_COMPARISON_STATUSES);

const ResultVerificationCheckDtoSchema = z.object({
  id: uuidSchema,
  eventId: uuidSchema,
  resultId: uuidSchema,
  participantId: z.string().min(1),
  playerName: z.string().min(1),
  resultRevision: revisionSchema,
  resultRank: z.number().int().positive(),
  scoreX10: z.number().int().nonnegative(),
  decisionCountAtCheck: z.number().int().nonnegative(),
  evidenceSource: evidenceSourceSchema,
  evidenceReference: z.string().min(1),
  comparisonStatus: comparisonStatusSchema,
  manualInterventionsReviewed: z.boolean(),
  note: z.string().nullable(),
  officialName: z.string().min(1),
  checkedAt: z.string().datetime(),
  current: z.boolean(),
  qualifies: z.boolean(),
});

const ResultListApprovalDtoSchema = z.object({
  signingEvidence: officialSigningEvidenceSchema.nullable().optional(),
  id: uuidSchema,
  eventId: uuidSchema,
  resultScope: resultScopeSchema,
  type: z.enum(['APPROVAL', 'REVOCATION']),
  snapshotRevision: revisionSchema,
  requiredIndividualChecks: z.number().int().nonnegative(),
  requiredTeamChecks: z.number().int().nonnegative(),
  checkIds: z.array(uuidSchema),
  statement: z.string().min(1),
  officialName: z.string().min(1),
  recordedAt: z.string().datetime(),
  reversesApprovalId: uuidSchema.nullable(),
  active: z.boolean(),
  current: z.boolean(),
});

const VerificationResultItemDtoSchema = z.object({
  entryStatus: participantEntryStatusSchema.nullable(),
  resultId: uuidSchema,
  participantId: z.string().min(1),
  subjectKind: z.enum(['INDIVIDUAL', 'MIXED_TEAM']),
  subjectId: z.string().min(1),
  revision: revisionSchema,
  rank: z.number().int().nonnegative(),
  playerName: z.string(),
  affiliation: z.string(),
  relayNumber: z.number().int().positive().nullable(),
  totalScore: z.number().nonnegative(),
  classificationCode: z.enum(CLASSIFICATION_CODES).nullable(),
  decisionCount: z.number().int().nonnegative(),
  projectionIssues: z.array(z.string()),
  status: z.enum(['published', 'confirmed']),
  evidenceSummary: resultEvidenceSummarySchema,
  required: z.boolean(),
  latestCheck: ResultVerificationCheckDtoSchema.nullable(),
  currentCheck: ResultVerificationCheckDtoSchema.nullable(),
});

const ResultVerificationStatusDtoSchema = z.object({
  eventId: uuidSchema,
  resultScope: resultScopeSchema,
  snapshotRevision: revisionSchema,
  configuredIndividualChecks: z.number().int().nonnegative(),
  configuredTeamChecks: z.number().int().nonnegative(),
  requiredIndividualChecks: z.number().int().nonnegative(),
  requiredTeamChecks: z.number().int().nonnegative(),
  teamVerificationSupported: z.boolean(),
  checkedIndividualResults: z.number().int().nonnegative(),
  checkedTeamResults: z.number().int().nonnegative(),
  teamVerificationRunId: uuidSchema.nullable(),
  allResultsConfirmed: z.boolean(),
  readyForApproval: z.boolean(),
  issues: z.array(z.string()),
  results: z.array(VerificationResultItemDtoSchema),
  currentApproval: ResultListApprovalDtoSchema.nullable(),
  approvalHistory: z.array(ResultListApprovalDtoSchema),
});

const AddVerificationCheckInputSchema = z.object({
  expectedPreviousCheckId: uuidSchema.nullable().optional(),
  eventId: uuidSchema,
  resultScope: resultScopeSchema,
  resultId: uuidSchema,
  resultRevision: revisionSchema,
  evidenceSource: evidenceSourceSchema,
  evidenceReference: z.string().trim().min(1).max(300),
  comparisonStatus: comparisonStatusSchema,
  manualInterventionsReviewed: z.boolean(),
  note: z.string().trim().min(1).max(2000).optional(),
  officialName: z.string().trim().min(1).max(200),
});

const ApproveResultListInputSchema = z.object({
  ...officialSigningRequestFields,
  eventId: uuidSchema,
  resultScope: resultScopeSchema,
  snapshotRevision: revisionSchema,
  statement: z.string().trim().min(1).max(1000),
  officialName: z.string().trim().min(1).max(200),
});

const RevokeResultListApprovalInputSchema = z.object({
  ...officialSigningRequestFields,
  approvalId: uuidSchema,
  reason: z.string().trim().min(1).max(1000),
  officialName: z.string().trim().min(1).max(200),
});

export type ResultVerificationCheckDto = z.infer<typeof ResultVerificationCheckDtoSchema>;
export type ResultListApprovalDto = z.infer<typeof ResultListApprovalDtoSchema>;
export type VerificationResultItemDto = z.infer<typeof VerificationResultItemDtoSchema>;
export type ResultVerificationStatusDto = z.infer<typeof ResultVerificationStatusDtoSchema>;
export type AddVerificationCheckPayload = z.infer<typeof AddVerificationCheckInputSchema>;
export type ApproveResultListPayload = z.infer<typeof ApproveResultListInputSchema>;
export type RevokeResultListApprovalPayload = z.infer<typeof RevokeResultListApprovalInputSchema>;

export const resultVerificationContract = defineContract('resultVerification', {
  getStatus: query(
    z.object({ eventId: uuidSchema, resultScope: resultScopeSchema }),
    queryResponseSchema(ResultVerificationStatusDtoSchema),
  ),
  addCheck: command(AddVerificationCheckInputSchema, commandDataResponseSchema(ResultVerificationCheckDtoSchema)),
  approve: command(ApproveResultListInputSchema, commandDataResponseSchema(ResultListApprovalDtoSchema)),
  revokeApproval: command(RevokeResultListApprovalInputSchema, commandDataResponseSchema(ResultListApprovalDtoSchema)),
});
