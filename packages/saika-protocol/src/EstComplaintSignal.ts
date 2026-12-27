// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';

import { RulePackIdentitySchema } from './CompetitionState';
import {
  refineSignalContext,
  refineSignalHistory,
  signalContextShape,
  signalHistoryShape,
  signalIdentityShape,
} from './SignalContext';

export const EstComplaintIssueSchema = z.enum([
  'SHOT_VALUE',
  'SHOT_NOT_REGISTERED',
  'TARGET_FAILURE',
  'TARGET_MEDIA_ADVANCE',
  'OTHER',
]);

const EstComplaintLastShotSchema = z.object({
  shotId: z.string().uuid(),
  shotNumberInSeries: z.number().int().positive(),
  firedAt: z.string().datetime(),
  receivedAt: z.string().datetime(),
});

const EstComplaintRuleContextSchema = z.object({
  round: z.enum(['ELIMINATION', 'QUALIFICATION', 'FINAL']),
  identity: RulePackIdentitySchema,
  procedures: z
    .array(
      z.object({
        phase: z.enum(['SIGHTING', 'MATCH']),
        issue: EstComplaintIssueSchema,
        review: z.enum(['SCORE_PROTEST', 'EST_COMPLAINT', 'FINAL_EST_COMPLAINT', 'OFFICIAL_REVIEW']),
        ruleReference: z.string().min(1),
        athleteGuidance: z.string().min(1),
        officialGuidance: z.string().min(1),
      }),
    )
    .readonly()
    .superRefine((procedures, context) => {
      const keys = procedures.map((procedure) => `${procedure.phase}:${procedure.issue}`);
      if (new Set(keys).size !== keys.length)
        context.addIssue({ code: 'custom', message: 'Duplicate EST complaint procedures' });
    }),
});

export const EstComplaintSignalContextSchema = z
  .object({
    rules: EstComplaintRuleContextSchema.optional(),
    missingShotProcedure: z
      .object({
        notification: z.enum(['BEFORE_NEXT_SHOT', 'AFTER_SERIES']),
        seriesRepeatAllowed: z.literal(false),
        ruleReference: z.string().min(1),
      })
      .optional(),
    ...signalContextShape,
    lastShot: EstComplaintLastShotSchema.nullable(),
  })
  .superRefine(refineSignalContext);

export const EstComplaintSignalPayloadSchema = z
  .object({
    ...signalIdentityShape,
    issue: EstComplaintIssueSchema.nullable(),
    context: EstComplaintSignalContextSchema.nullable(),
    ...signalHistoryShape,
  })
  .superRefine(refineSignalHistory);

export type EstComplaintIssue = z.infer<typeof EstComplaintIssueSchema>;
export type EstComplaintSignalPayload = z.infer<typeof EstComplaintSignalPayloadSchema>;
