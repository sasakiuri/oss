// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

import { compareUtcInstants } from './compareUtcInstants';

export const RangeOfficerRequestPayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    laneId: z.string().uuid(),
    status: z.enum(['ACTIVE', 'CLEARED']),
    requestId: z.string().uuid().nullable(),
    category: z.enum(['ASSISTANCE', 'EQUIPMENT', 'TARGET', 'SCORING', 'SAFETY', 'OTHER']).nullable(),
    message: z.string().max(500).nullable(),
    requestedAt: z.string().datetime().nullable(),
    clearedAt: z.string().datetime().nullable(),
    clearedBy: z.string().min(1).nullable(),
    publishedAt: z.string().datetime(),
  })
  .superRefine((state, context) => {
    if (state.status === 'ACTIVE') {
      if (!state.requestId || !state.category || !state.requestedAt) {
        context.addIssue({ code: 'custom', message: 'An active request requires identity, category and time' });
      }
      if (state.clearedAt || state.clearedBy) {
        context.addIssue({ code: 'custom', message: 'An active request cannot contain clearance data' });
      }
      return;
    }

    if (!state.requestId) {
      if (state.category || state.message || state.requestedAt || state.clearedAt || state.clearedBy) {
        context.addIssue({ code: 'custom', message: 'An empty cleared state cannot contain request history' });
      }
      return;
    }

    if (!state.category || !state.requestedAt || !state.clearedAt || !state.clearedBy?.trim()) {
      context.addIssue({ code: 'custom', message: 'A cleared request history is incomplete' });
    } else if (compareUtcInstants(state.clearedAt, state.requestedAt) < 0) {
      context.addIssue({ code: 'custom', path: ['clearedAt'], message: 'clearedAt cannot precede requestedAt' });
    }
  });

export type RangeOfficerRequestPayload = z.infer<typeof RangeOfficerRequestPayloadSchema>;
