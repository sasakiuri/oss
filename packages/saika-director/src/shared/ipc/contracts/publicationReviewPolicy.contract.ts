import { z } from 'zod';
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { officialSigningEvidenceSchema } from './officialSigning.schema';
import { reviewSettingsSchema } from './resultPublication.contract';
import { resultScopeSchema } from './resultScope.schema';
import { uuidSchema, sha256HexSchema } from './primitives.schema';

const scope = z.object({ eventId: uuidSchema, resultScope: resultScopeSchema });
const mode = z.enum(['INHERIT', 'PINNED']);
export const publicationReviewPolicyEntrySchema = scope.extend({
  id: uuidSchema,
  mode,
  settings: reviewSettingsSchema,
  reason: z.string().trim().min(1).max(2000),
  signingEvidence: officialSigningEvidenceSchema,
  profileReview: z
    .object({
      fileId: uuidSchema,
      closureId: uuidSchema,
      recordedBy: uuidSchema,
      appointmentId: uuidSchema,
    })
    .optional(),
  recordedAt: z.string().datetime(),
});
const status = scope.extend({
  mode,
  effectiveSettings: reviewSettingsSchema,
  defaults: reviewSettingsSchema,
  revision: sha256HexSchema,
  editable: z.boolean(),
  requiresProfileReview: z.boolean().optional(),
  history: z.array(publicationReviewPolicyEntrySchema),
});
const save = scope.extend({
  mode,
  settings: reviewSettingsSchema,
  profileReviewFileId: uuidSchema.nullable().optional(),
  expectedRevision: sha256HexSchema,
  reason: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
});
export type PublicationReviewPolicyEntry = z.infer<typeof publicationReviewPolicyEntrySchema>;
export type PublicationReviewPolicyStatus = z.infer<typeof status>;
export type SavePublicationReviewPolicy = z.infer<typeof save>;
export const publicationReviewPolicyContract = defineContract('publicationReviewPolicy', {
  get: query(scope, queryResponseSchema(status)),
  save: command(save, commandDataResponseSchema(status)),
});
