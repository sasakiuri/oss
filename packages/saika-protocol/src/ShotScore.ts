// SPDX-License-Identifier: Apache-2.0
import type { z } from 'zod';

type ShotScore = {
  rawScoreX10: number;
  effectiveScoreX10?: number | undefined;
};

/** Old Lanes send just rawScoreX10. The two names always refer to the same adopted score. */
export function refineShotScore(shot: ShotScore, context: z.core.$RefinementCtx<ShotScore>): void {
  if (shot.effectiveScoreX10 !== undefined && shot.rawScoreX10 !== shot.effectiveScoreX10) {
    context.addIssue({
      code: 'custom',
      path: ['rawScoreX10'],
      message: 'rawScoreX10 must equal effectiveScoreX10 when both are present',
    });
  }
}
