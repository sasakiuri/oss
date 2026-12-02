// SPDX-License-Identifier: MIT
import { z } from 'zod';
import { command, commandDataResponseSchema, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { resultScopeSchema } from './resultScope.schema';

const uuid = z.string().uuid();
const scope = z.object({ eventId: uuid, resultScope: resultScopeSchema });
const channel = z.enum(['BOARD', 'EMAIL', 'PRINT', 'OTHER']);
const outcome = z.enum(['REPLACEMENT_SENT', 'RECIPIENT_NOTIFIED', 'COPY_RECOVERED', 'UNRECOVERABLE']);
const reference = z.string().trim().min(1).max(1000);
const delivery = z.object({
  kind: z.literal('DELIVERY'),
  channel,
  officialPosting: z.boolean(),
  designationReference: reference.optional(),
  artifactSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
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
const input = z.discriminatedUnion('kind', [
  common.extend({ ...delivery.shape, publicationId: uuid }),
  common.extend({ ...followUp.shape, deliveryId: uuid }),
]);
const edition = z.object({
  publicationId: uuid,
  version: z.number().int().positive(),
  purpose: z.enum(['PRELIMINARY_RESULTS', 'FINAL_RESULTS', 'FINALS_DECLARATION']),
  snapshotRevision: z.string().regex(/^[0-9a-f]{64}$/),
  publishedAt: z.string().datetime(),
});
const noticeRequest = scope.extend({
  publicationId: uuid,
  channel,
  officialPosting: z.boolean(),
  designationReference: reference.optional(),
});
const notice = edition.extend({
  ...scope.shape,
  eventName: z.string(),
  channel,
  officialPosting: z.boolean(),
  checkedAt: z.string().datetime(),
  state: z.string(),
  protestPending: z.boolean(),
  content: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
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
const register = z.object({ editions: z.array(edition), records: z.array(record) });

export type ResultNoticeScope = z.infer<typeof scope>;
export type ResultNoticeRequest = z.infer<typeof noticeRequest>;
export type PublicResultNotice = z.infer<typeof notice>;
export type RecordResultNotice = z.infer<typeof input>;
export type ResultNoticeRegisterDto = z.infer<typeof register>;
export const resultNoticeOperations = {
  getNoticeRegister: query(scope, queryResponseSchema(register)),
  prepareNotice: command(noticeRequest, commandDataResponseSchema(notice)),
  recordNotice: command(input, commandDataResponseSchema(register)),
};

export const resultNoticeChannels = {
  BOARD: 'Noticeboard',
  EMAIL: 'Email',
  PRINT: 'Printed copy',
  OTHER: 'Other',
} as const;
