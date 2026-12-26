// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { resultScopeSchema } from './resultScope.schema';
import { uuidSchema as uuid, sha256HexSchema } from './primitives.schema';

export const resultNoticeScopeSchema = z.object({ eventId: uuid, resultScope: resultScopeSchema });
const scope = resultNoticeScopeSchema;
const channel = z.enum(['BOARD', 'EMAIL', 'PRINT', 'OTHER']);
const outcome = z.enum(['REPLACEMENT_SENT', 'RECIPIENT_NOTIFIED', 'COPY_RECOVERED', 'UNRECOVERABLE']);
const reference = z.string().trim().min(1).max(1000);
const delivery = z.object({
  kind: z.literal('DELIVERY'),
  channel,
  officialPosting: z.boolean(),
  designationReference: reference.optional(),
  artifactSha256: sha256HexSchema.optional(),
  audience: z.string().trim().min(1).max(500),
  reference,
});
const followUp = z.object({
  kind: z.literal('FOLLOW_UP'),
  outcome,
  replacementPublicationId: uuid.optional(),
  reference,
});
const common = scope.extend({
  id: uuid,
  occurredAt: z.string().datetime(),
  recordedBy: z.string().trim().max(200).optional(),
});
export const recordResultNoticeSchema = z.discriminatedUnion('kind', [
  common.extend({ ...delivery.shape, publicationId: uuid }),
  common.extend({ ...followUp.shape, deliveryId: uuid }),
]);
const edition = z.object({
  publicationId: uuid,
  version: z.number().int().positive(),
  purpose: z.enum(['PRELIMINARY_RESULTS', 'FINAL_RESULTS', 'FINALS_DECLARATION']),
  snapshotRevision: sha256HexSchema,
  publishedAt: z.string().datetime(),
});
export const resultNoticeRequestSchema = scope.extend({
  publicationId: uuid,
  channel,
  officialPosting: z.boolean(),
  designationReference: reference.optional(),
});
export const publicResultNoticeSchema = edition.extend({
  ...scope.shape,
  eventName: z.string(),
  channel,
  officialPosting: z.boolean(),
  checkedAt: z.string().datetime(),
  state: z.string(),
  protestPending: z.boolean(),
  content: z.string(),
  sha256: sha256HexSchema,
});
const record = z.object({
  id: uuid,
  publicationId: uuid,
  deliveryId: uuid.nullable(),
  occurredAt: z.string().datetime(),
  recordedAt: z.string().datetime(),
  recordedBy: z.string(),
  details: z.discriminatedUnion('kind', [delivery, followUp]),
});
export const resultNoticeRegisterSchema = z.object({ editions: z.array(edition), records: z.array(record) });

export type ResultNoticeScope = z.infer<typeof scope>;
export type ResultNoticeRequest = z.infer<typeof resultNoticeRequestSchema>;
export type PublicResultNotice = z.infer<typeof publicResultNoticeSchema>;
export type RecordResultNotice = z.infer<typeof recordResultNoticeSchema>;
export type ResultNoticeRegisterDto = z.infer<typeof resultNoticeRegisterSchema>;

export const resultNoticeChannels = {
  BOARD: 'Noticeboard',
  EMAIL: 'Email',
  PRINT: 'Printed copy',
  OTHER: 'Other',
} as const;
