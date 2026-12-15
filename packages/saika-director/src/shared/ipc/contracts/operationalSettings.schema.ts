import { z } from 'zod';

export const OPERATIONAL_MODES = ['DISABLED', 'ADVISORY', 'REQUIRED'] as const;
/** How strictly a check applies: not at all, as a warning, or as a block. */
export type OperationalMode = (typeof OPERATIONAL_MODES)[number];

export const OperationalModeSchema = z.enum(OPERATIONAL_MODES);
export const OperationalModesSchema = z
  .record(z.string().min(1).max(100), OperationalModeSchema)
  .refine((value) => Object.keys(value).length <= 100, 'Choose at most 100 settings');
