import { z } from 'zod';

import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';

import {
  caseScopeDtoSchema,
  caseScopeInputSchema,
  linkCaseScopeInputSchema,
  refineUniqueCaseScopes,
} from './caseScope.schema';
import { uuidSchema, sha256HexSchema } from './primitives.schema';

export const TARGET_EXAMINATION_ISSUE_KINDS = [
  'SIGHTING_COMPLAINT',
  'NO_SHOT_INDICATION',
  'UNEXPECTED_ZERO',
  'SCORE_VALUE_PROTEST',
  'PAPER_OR_RUBBER_FAILURE',
  'SINGLE_TARGET_FAILURE',
  'RANGE_TARGET_FAILURE',
  'OTHER',
] as const;

export const TARGET_EXAMINATION_ENTRY_TYPES = [
  'NOTE',
  'DECISION',
  'HOLD_RELEASED',
  'HOLD_REINSTATED',
  'CLOSED',
  'REOPENED',
  'VOID',
] as const;

export const TARGET_EXAMINATION_STATUSES = ['OPEN', 'CLOSED', 'VOID'] as const;

export const TARGET_EXAMINATION_EVIDENCE_TYPES = [
  'CONTROL_SHEET',
  'BACKING_CARD',
  'BACKING_TARGET',
  'WITNESS_STRIP',
  'RUBBER_BAND',
  'RANGE_INCIDENT_REPORT',
  'EST_LOG_PRINT',
  'EST_COMPUTER_RECORD',
  'TARGET_FACE',
  'OTHER',
] as const;

const issueKindSchema = z.enum(TARGET_EXAMINATION_ISSUE_KINDS);
const evidenceTypeSchema = z.enum(TARGET_EXAMINATION_EVIDENCE_TYPES);
const entryTypeSchema = z.enum(TARGET_EXAMINATION_ENTRY_TYPES);

const TargetExaminationEvidenceDtoSchema = z.object({
  id: uuidSchema,
  caseId: uuidSchema,
  type: evidenceTypeSchema,
  description: z.string().min(1),
  reference: z.string().min(1).nullable(),
  contentHashSha256: sha256HexSchema.nullable(),
  collectedBy: z.string().min(1),
  collectedAt: z.string().datetime(),
  recordedAt: z.string().datetime(),
});

const TargetExaminationEntryDtoSchema = z.object({
  id: uuidSchema,
  caseId: uuidSchema,
  type: entryTypeSchema,
  statement: z.string().min(1),
  ruleReference: z.string().min(1).nullable(),
  officialName: z.string().min(1),
  recordedAt: z.string().datetime(),
});

const TargetExaminationCaseDtoSchema = z.object({
  id: uuidSchema,
  issueKind: issueKindSchema,
  occurredAt: z.string().datetime(),
  laneId: z.string().min(1).nullable(),
  firingPointNumber: z.number().int().positive().nullable(),
  relayNumber: z.number().int().positive().nullable(),
  athleteName: z.string().min(1).nullable(),
  shotId: z.string().min(1).nullable(),
  summary: z.string().min(1),
  details: z.string().min(1),
  ruleReferences: z.string().min(1),
  openedBy: z.string().min(1),
  createdAt: z.string().datetime(),
  scopes: z.array(caseScopeDtoSchema).min(1),
  evidence: z.array(TargetExaminationEvidenceDtoSchema),
  entries: z.array(TargetExaminationEntryDtoSchema),
  status: z.enum(TARGET_EXAMINATION_STATUSES),
  evidenceHoldActive: z.boolean(),
  workflow: z.object({
    policyId: z.string().min(1),
    advisoryOnly: z.literal(true),
    readyForJuryDecision: z.boolean(),
    steps: z.array(
      z.object({
        id: z.string().min(1),
        label: z.string().min(1),
        ruleReference: z.string().min(1),
        status: z.enum(['COMPLETE', 'MISSING', 'MANUAL_CONFIRMATION']),
        guidance: z.string().min(1),
      }),
    ),
  }),
});

const CreateTargetExaminationCaseInputSchema = z
  .object({
    scopes: z.array(caseScopeInputSchema).min(1).max(4),
    issueKind: issueKindSchema,
    occurredAt: z.string().datetime(),
    laneId: z.string().trim().min(1).max(200).optional(),
    firingPointNumber: z.number().int().positive().optional(),
    relayNumber: z.number().int().positive().optional(),
    athleteName: z.string().trim().min(1).max(300).optional(),
    shotId: z.string().trim().min(1).max(200).optional(),
    summary: z.string().trim().min(1).max(300),
    details: z.string().trim().min(1).max(5000),
    ruleReferences: z.string().trim().min(1).max(500),
    openedBy: z.string().trim().min(1).max(200),
  })
  .superRefine(refineUniqueCaseScopes);

const AddTargetExaminationEvidenceInputSchema = z.object({
  caseId: uuidSchema,
  type: evidenceTypeSchema,
  description: z.string().trim().min(1).max(2000),
  reference: z.string().trim().min(1).max(1000).optional(),
  contentHashSha256: z
    .string()
    .trim()
    .regex(/^[a-fA-F0-9]{64}$/)
    .optional(),
  collectedBy: z.string().trim().min(1).max(200),
  collectedAt: z.string().datetime(),
});

const entryBase = {
  caseId: uuidSchema,
  statement: z.string().trim().min(1).max(3000),
  officialName: z.string().trim().min(1).max(200),
};

const AppendTargetExaminationEntryInputSchema = z.discriminatedUnion('type', [
  z.object({ ...entryBase, type: z.literal('NOTE'), ruleReference: z.string().trim().min(1).max(500).optional() }),
  z.object({ ...entryBase, type: z.literal('DECISION'), ruleReference: z.string().trim().min(1).max(500) }),
  z.object({
    ...entryBase,
    type: z.literal('HOLD_RELEASED'),
    ruleReference: z.string().trim().min(1).max(500).optional(),
  }),
  z.object({
    ...entryBase,
    type: z.literal('HOLD_REINSTATED'),
    ruleReference: z.string().trim().min(1).max(500).optional(),
  }),
  z.object({ ...entryBase, type: z.literal('CLOSED'), ruleReference: z.string().trim().min(1).max(500).optional() }),
  z.object({ ...entryBase, type: z.literal('REOPENED'), ruleReference: z.string().trim().min(1).max(500).optional() }),
  z.object({ ...entryBase, type: z.literal('VOID'), ruleReference: z.string().trim().min(1).max(500).optional() }),
]);

export type TargetExaminationIssueKindDto = z.infer<typeof issueKindSchema>;
export type TargetExaminationEvidenceTypeDto = z.infer<typeof evidenceTypeSchema>;
export type TargetExaminationEntryTypeDto = z.infer<typeof entryTypeSchema>;
export type TargetExaminationEvidenceDto = z.infer<typeof TargetExaminationEvidenceDtoSchema>;
export type TargetExaminationEntryDto = z.infer<typeof TargetExaminationEntryDtoSchema>;
export type TargetExaminationCaseDto = z.infer<typeof TargetExaminationCaseDtoSchema>;
export type CreateTargetExaminationCasePayload = z.infer<typeof CreateTargetExaminationCaseInputSchema>;
export type AddTargetExaminationEvidencePayload = z.infer<typeof AddTargetExaminationEvidenceInputSchema>;
export type AppendTargetExaminationEntryPayload = z.infer<typeof AppendTargetExaminationEntryInputSchema>;

export const targetExaminationsContract = defineContract('targetExaminations', {
  listAll: query(queryResponseSchema(z.array(TargetExaminationCaseDtoSchema))),
  listByScope: query(caseScopeInputSchema, queryResponseSchema(z.array(TargetExaminationCaseDtoSchema))),
  create: command(CreateTargetExaminationCaseInputSchema, commandDataResponseSchema(TargetExaminationCaseDtoSchema)),
  linkScope: command(linkCaseScopeInputSchema, commandDataResponseSchema(TargetExaminationCaseDtoSchema)),
  addEvidence: command(
    AddTargetExaminationEvidenceInputSchema,
    commandDataResponseSchema(TargetExaminationCaseDtoSchema),
  ),
  appendEntry: command(
    AppendTargetExaminationEntryInputSchema,
    commandDataResponseSchema(TargetExaminationCaseDtoSchema),
  ),
});
