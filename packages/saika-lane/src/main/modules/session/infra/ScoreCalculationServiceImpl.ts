// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_TARGET_SCORING_PROFILE_BY_DISCIPLINE,
  getTargetScoringProfile,
  type ScoringGaugeProfileId,
  type TargetScoringProfileId,
} from '@sasakiuri/saika-rules';

import { Discipline } from '@/main/modules/session/domain/Discipline';
import { ScoreCalculationService } from '@/main/modules/session/domain/ScoreCalculationService';
import { TargetDesign } from '@/main/modules/target/domain/TargetDesign';

/** Caches target designs for coordinate scoring. */
export class ScoreCalculationServiceImpl implements ScoreCalculationService {
  private readonly targetDesignCache: Map<string, TargetDesign>;

  constructor() {
    this.targetDesignCache = new Map();
  }

  getTargetDesign(
    discipline: Discipline,
    profileId?: TargetScoringProfileId,
    scoringGaugeProfileId?: ScoringGaugeProfileId,
  ): TargetDesign {
    const effectiveProfileId = profileId ?? DEFAULT_TARGET_SCORING_PROFILE_BY_DISCIPLINE[discipline.value];
    const effectiveGaugeId =
      scoringGaugeProfileId ?? getTargetScoringProfile(effectiveProfileId).defaultScoringGaugeProfileId;
    const cacheKey = `${discipline.value}:${effectiveProfileId}:${effectiveGaugeId}`;

    const cachedDesign = this.targetDesignCache.get(cacheKey);
    if (cachedDesign !== undefined) {
      return cachedDesign;
    }

    const targetDesign = TargetDesign.forDiscipline(discipline, effectiveProfileId, effectiveGaugeId);

    this.targetDesignCache.set(cacheKey, targetDesign);

    return targetDesign;
  }
}
