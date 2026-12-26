// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { resultScopeSchema } from './resultScope.schema';
import { uuidSchema as id, sha256HexSchema as digest } from './primitives.schema';

export const awardReviewInput = z.object({ championshipId: id, bookId: id, presentationId: id, revisedBookId: id });
const result = z.object({
  eventId: id,
  scope: resultScopeSchema,
  participantId: z.string().min(1),
  resultId: id,
  subjectKind: z.enum(['INDIVIDUAL', 'MIXED_TEAM']),
  name: z.string(),
  rank: z.number(),
  totalScore: z.number(),
  classificationCode: z.string().nullable(),
  entryStatus: z.string(),
  snapshotRevision: z.string().nullable(),
  rowDigest: digest,
});
const edition = z.object({
  bookId: id,
  version: z.number().int().positive(),
  sourceHash: digest,
  certified: z.boolean(),
});
export const awardReview = z.object({
  presentationId: id,
  originalEdition: edition,
  revisedEdition: edition,
  state: z.enum([
    'ORIGINAL_RESULT_UNIDENTIFIED',
    'RESULT_MISSING',
    'RESULT_AMBIGUOUS',
    'RESULT_REPLACED',
    'RESULT_CHANGED',
    'RESULT_SOURCE_CHANGED',
    'RESULT_UNCHANGED',
  ]),
  original: result.nullable(),
  revised: z.array(result),
  corrections: z.array(
    z.object({ applicationId: id, caseId: id, decisionId: id, recordedAt: z.string(), withdrawn: z.boolean() }),
  ),
  rosterRequests: z.array(
    z.object({
      caseId: id,
      teamId: z.string(),
      rosterRevision: z.number(),
      rosterDigest: digest,
      receivedAt: z.string(),
      previouslyListed: z.boolean(),
      proposed: z.boolean(),
    }),
  ),
});
export type BookAwardReviewInput = z.infer<typeof awardReviewInput>;
export type BookAwardReview = z.infer<typeof awardReview>;
