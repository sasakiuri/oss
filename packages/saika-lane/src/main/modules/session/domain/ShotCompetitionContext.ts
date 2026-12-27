// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

/** Competition coordinates captured before shot recording changes its progress. */
export const ShotCompetitionContextSchema = z
  .object({
    competitionId: z.string().min(1),
    stageIndex: z.number().int().nonnegative(),
    seriesIndex: z.number().int().nonnegative(),
    /** Only normal ATHLETE classification may supply an observed target mode. */
    athleteModeObserved: z.literal(true).optional(),
    /** The admission window can change while the shot is being saved. */
    shootOff: z.object({ runId: z.uuid(), iteration: z.number().int().positive() }).readonly().optional(),
  })
  .readonly();
export type ShotCompetitionContext = z.infer<typeof ShotCompetitionContextSchema>;

export function parseShotCompetitionContext(value: unknown): ShotCompetitionContext {
  const result = ShotCompetitionContextSchema.safeParse(value);
  if (!result.success) throw new Error('Shot competition context is invalid');
  return result.data;
}
