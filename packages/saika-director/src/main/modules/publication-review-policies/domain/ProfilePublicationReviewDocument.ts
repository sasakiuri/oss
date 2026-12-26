// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

const text = z.string().trim().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const finding = z.object({ outcome: z.literal('VERIFIED'), originalSha256: digest });

/** An external jurisdictional decision that a profile's results may be published. */
export const ProfilePublicationReviewDocumentSchema = z.object({
  format: z.literal('saika-profile-publication-review-v1'),
  purpose: z.literal('RESULT_PUBLICATION'),
  championshipId: z.string().uuid(),
  eventId: z.string().uuid(),
  resultScope: z.enum(['QUALIFICATION', 'FINAL']),
  eventCode: text,
  directorVersion: text,
  rulePackFingerprint: digest,
  issuingAuthority: text,
  decisionReference: text,
  decisionOriginalSha256: digest,
  examinedAt: z.iso.datetime({ offset: true }),
  equipmentModel: text,
  equipmentRevision: text,
  inputDefinition: text,
  findings: z.object({ softwareEdition: finding, eventRules: finding, equipment: finding, inputPrecision: finding }),
});
