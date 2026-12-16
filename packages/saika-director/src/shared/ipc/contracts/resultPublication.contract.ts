import { z } from 'zod';

import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';

import { wireCounter } from './wire.schema';
import { participantEntryStatusSchema } from './championship.contract';
import {
  publicResultNoticeSchema,
  recordResultNoticeSchema,
  resultNoticeRegisterSchema,
  resultNoticeRequestSchema,
  resultNoticeScopeSchema,
} from './resultNotice.schema';
import { resultScopeSchema } from './resultScope.schema';
import { CLASSIFICATION_CODES } from './athleteSanctions.contract';
import { RankedResultDtoSchema } from './results.contract';
import { uuidSchema, sha256HexSchema as revisionSchema } from './primitives.schema';

const statusSchema = z.enum([
  'DRAFT',
  'PRELIMINARY',
  'DEADLINE_REVIEW',
  'PROTEST_PENDING',
  'PROTEST_CLOSED',
  'OFFICIAL',
]);

const entryBase = {
  id: uuidSchema,
  eventId: uuidSchema,
  resultScope: resultScopeSchema,
  preliminaryId: uuidSchema,
  recordedAt: z.string().datetime(),
};

const deadlineRulingFacts = {
  protestEndsAt: z.string().datetime(),
  issuedBy: z.string().trim().min(1).max(200),
  ruleReference: z.string().trim().min(1).max(1000),
  reason: z.string().trim().min(1).max(2000),
  evidenceReference: z.string().trim().min(1).max(1000),
  recordedBy: z.string().trim().min(1).max(200),
};

export const publicationRowsSchema = z.array(
  z.object({
    resultId: uuidSchema,
    rank: z.number().int().nonnegative(),
    entryStatus: participantEntryStatusSchema.nullable(),
    playerName: z.string(),
    affiliation: z.string(),
    totalScore: z.number().nonnegative(),
    classificationCode: z.enum(CLASSIFICATION_CODES).nullable(),
  }),
);

export type PublicationRow = z.infer<typeof publicationRowsSchema>[number];

const ResultPublicationEntryDtoSchema = z.discriminatedUnion('type', [
  z.object({
    ...entryBase,
    type: z.literal('PRELIMINARY_PUBLISHED'),
    postingLocation: z.string().trim().min(1).max(300).optional(),
    postingReference: z.string().trim().min(1).max(1000).optional(),
    snapshotRevision: revisionSchema,
    postedAt: z.string().datetime(),
    protestEndsAt: z.string().datetime().nullable(),
    officialName: z.string().min(1),
  }),
  z.object({
    ...entryBase,
    ...deadlineRulingFacts,
    type: z.literal('DEADLINE_RULING_RECORDED'),
    recorderActorId: uuidSchema.nullable(),
  }),
  z.object({
    ...entryBase,
    type: z.literal('PROTEST_REGISTERED'),
    protestReference: z.string().min(1),
  }),
  z.object({
    ...entryBase,
    type: z.literal('PROTEST_RESOLVED'),
    protestReference: z.string().min(1),
    resolution: z.string().min(1),
    officialName: z.string().min(1),
  }),
  z.object({
    ...entryBase,
    type: z.literal('OFFICIAL_PUBLISHED'),
    snapshotRevision: revisionSchema,
    approvalId: uuidSchema,
    officialName: z.string().min(1),
  }),
]);

export const publicationSummarySchema = z.object({
  eventId: uuidSchema,
  resultScope: resultScopeSchema,
  status: statusSchema,
  publicationRevision: wireCounter,
  preliminaryId: uuidSchema.nullable(),
  publicationSnapshotRevision: revisionSchema.nullable(),
  currentSnapshotRevision: revisionSchema.nullable(),
  publicationCurrent: z.boolean(),
  referenceOnly: z.literal(true).optional(),
  postedAt: z.string().datetime().nullable(),
  protestEndsAt: z.string().datetime().nullable(),
  openProtestReferences: z.array(z.string().min(1)),
  officialPublishedAt: z.string().datetime().nullable(),
  approvalId: uuidSchema.nullable(),
  canRegisterProtest: z.boolean(),
  canPublishOfficial: z.boolean(),
  issues: z.array(z.string()),
});
const ResultPublicationStatusDtoSchema = publicationSummarySchema.extend({
  currentRows: publicationRowsSchema,
  publishedRows: publicationRowsSchema.nullable(),
  history: z.array(ResultPublicationEntryDtoSchema),
});

const FinalResultDeclarationDtoSchema = z.object({
  id: uuidSchema,
  eventId: uuidSchema,
  snapshotRevision: revisionSchema,
  approvalId: uuidSchema,
  finalProtestsResolved: z.literal(true),
  resultProcessConfirmed: z.literal(true),
  statement: z.string().min(1),
  officialName: z.string().min(1),
  ruleReference: z.string().min(1),
  declaredAt: z.string().datetime(),
});

const FinalResultDeclarationStatusDtoSchema = z.object({
  eventId: uuidSchema,
  currentSnapshotRevision: revisionSchema.nullable(),
  currentApprovalId: uuidSchema.nullable(),
  declaration: FinalResultDeclarationDtoSchema.nullable(),
  declarationCurrent: z.boolean(),
  referenceOnly: z.literal(true).optional(),
  canDeclare: z.boolean(),
  issues: z.array(z.string()),
});

const eventScopeInput = z.object({ eventId: uuidSchema, resultScope: resultScopeSchema });
const officialNameSchema = z.string().trim().min(1).max(200);

const ResultBoardSnapshotDtoSchema = z.object({
  eventId: uuidSchema,
  resultScope: resultScopeSchema,
  snapshotRevision: revisionSchema,
  checkedAt: z.string().datetime(),
  protestPending: z.literal(true).optional(),
  referenceOnly: z.literal(true).optional(),
  state: z.enum([
    'DRAFT',
    'PRELIMINARY',
    'DEADLINE_REVIEW',
    'PROTEST_PENDING',
    'PROTEST_CLOSED',
    'OFFICIAL',
    'FINAL',
    'REVIEW_REQUIRED',
  ]),
  postedAt: z.string().datetime().nullable(),
  protestEndsAt: z.string().datetime().nullable(),
  results: publicationRowsSchema,
});
export type ResultBoardSnapshotDto = z.infer<typeof ResultBoardSnapshotDtoSchema>;

const printableResultListInput = z.object({
  eventId: uuidSchema,
  relayNumber: z.number().int().positive().optional(),
});
/**
 * The Qualification results of an event, or of one relay, with the certification printed beneath them, both from one
 * read of the current result list.
 */
const PrintableResultListDtoSchema = z.object({
  results: z.array(RankedResultDtoSchema),
  certification: z.object({
    status: statusSchema,
    postedAt: z.string().datetime().nullable(),
    protestEndsAt: z.string().datetime().nullable(),
    approvalOfficialName: z.string().nullable(),
    publicationCurrent: z.boolean(),
    referenceOnly: z.literal(true).optional(),
    protestPending: z.boolean(),
  }),
});
export type PrintableResultListDto = z.infer<typeof PrintableResultListDtoSchema>;

export type ResultPublicationStatusDto = z.infer<typeof ResultPublicationStatusDtoSchema>;
export type PublishPreliminaryResultsPayload = z.infer<typeof PublishPreliminaryResultsInputSchema>;
export type PublishOfficialResultsPayload = z.infer<typeof PublishOfficialResultsInputSchema>;
export type FinalResultDeclarationDto = z.infer<typeof FinalResultDeclarationDtoSchema>;
export type FinalResultDeclarationStatusDto = z.infer<typeof FinalResultDeclarationStatusDtoSchema>;
export type DeclareFinalResultsPayload = z.infer<typeof DeclareFinalResultsInputSchema>;

// Only a Qualification result list is published; a Final is declared (declareFinal).
const PublishOfficialResultsInputSchema = eventScopeInput.extend({
  resultScope: z.literal('QUALIFICATION'),
  officialName: officialNameSchema,
  expectedPublicationRevision: wireCounter,
  commandId: uuidSchema.optional(),
});
const PublishPreliminaryResultsInputSchema = PublishOfficialResultsInputSchema.extend({
  posting: z.object({
    snapshotRevision: revisionSchema,
    postedAt: z.string().datetime().optional(),
    location: z.string().trim().min(1).max(300),
    reference: z.string().trim().min(1).max(1000).optional(),
  }),
});
const recordDeadlineRulingInput = eventScopeInput.extend({ preliminaryId: uuidSchema, ...deadlineRulingFacts });
export type RecordDeadlineRulingPayload = z.infer<typeof recordDeadlineRulingInput>;
const RegisterResultProtestInputSchema = eventScopeInput.extend({
  protestReference: z.string().trim().min(1).max(200),
});
const ResolveResultProtestInputSchema = RegisterResultProtestInputSchema.extend({
  resolution: z.string().trim().min(1).max(2000),
  officialName: officialNameSchema,
});
const DeclareFinalResultsInputSchema = z.object({
  eventId: uuidSchema,
  finalProtestsResolved: z.boolean(),
  resultProcessConfirmed: z.boolean(),
  statement: z.string().trim().min(1).max(1000),
  officialName: officialNameSchema,
});

export const reviewSettingsSchema = z.object({
  requireObservationReviews: z.boolean().default(true),
  requireIncidentReports: z.boolean(),
  requireFinalRecoveriesComplete: z.boolean(),
  requireProtestCasesComplete: z.boolean(),
  requireEquipmentChecksComplete: z.boolean(),
});
export type ResultPublicationReviewSettingsDto = z.infer<typeof reviewSettingsSchema>;

export const resultPublicationContract = defineContract('resultPublication', {
  getNoticeRegister: query(resultNoticeScopeSchema, queryResponseSchema(resultNoticeRegisterSchema)),
  prepareNotice: command(resultNoticeRequestSchema, commandDataResponseSchema(publicResultNoticeSchema)),
  recordNotice: command(recordResultNoticeSchema, commandDataResponseSchema(resultNoticeRegisterSchema)),
  getBoardSnapshot: query(eventScopeInput, queryResponseSchema(ResultBoardSnapshotDtoSchema)),
  getPrintableList: query(printableResultListInput, queryResponseSchema(PrintableResultListDtoSchema)),
  getReviewSettings: query(queryResponseSchema(reviewSettingsSchema)),
  setReviewSettings: command(reviewSettingsSchema, commandDataResponseSchema(reviewSettingsSchema)),
  getStatus: query(eventScopeInput, queryResponseSchema(ResultPublicationStatusDtoSchema)),
  publishPreliminary: command(
    PublishPreliminaryResultsInputSchema,
    commandDataResponseSchema(ResultPublicationStatusDtoSchema),
  ),
  recordDeadlineRuling: command(recordDeadlineRulingInput, commandDataResponseSchema(ResultPublicationStatusDtoSchema)),
  registerProtest: command(
    RegisterResultProtestInputSchema,
    commandDataResponseSchema(ResultPublicationStatusDtoSchema),
  ),
  resolveProtest: command(ResolveResultProtestInputSchema, commandDataResponseSchema(ResultPublicationStatusDtoSchema)),
  publishOfficial: command(
    PublishOfficialResultsInputSchema,
    commandDataResponseSchema(ResultPublicationStatusDtoSchema),
  ),
  getFinalDeclarationStatus: query(
    z.object({ eventId: uuidSchema }),
    queryResponseSchema(FinalResultDeclarationStatusDtoSchema),
  ),
  declareFinal: command(
    DeclareFinalResultsInputSchema,
    commandDataResponseSchema(FinalResultDeclarationStatusDtoSchema),
  ),
});
