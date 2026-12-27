// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';

import {
  refineSignalContext,
  refineSignalHistory,
  signalContextShape,
  signalHistoryShape,
  signalIdentityShape,
} from './SignalContext';

const QualificationMalfunctionSignalContextSchema = z.object(signalContextShape).superRefine(refineSignalContext);

export const QualificationMalfunctionSignalPayloadSchema = z
  .object({
    ...signalIdentityShape,
    context: QualificationMalfunctionSignalContextSchema.nullable(),
    ...signalHistoryShape,
  })
  .superRefine(refineSignalHistory);

export type QualificationMalfunctionSignalPayload = z.infer<typeof QualificationMalfunctionSignalPayloadSchema>;
