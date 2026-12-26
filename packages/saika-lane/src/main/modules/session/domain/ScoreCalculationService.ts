// SPDX-License-Identifier: Apache-2.0
import type { ScoringGaugeProfileId, TargetScoringProfileId } from '@sasakiuri/saika-rules';

import { Discipline } from '@/main/modules/session/domain/Discipline';
import { TargetDesign } from '@/main/modules/target/domain/TargetDesign';

/** Resolves the design used for scoring with the selected target face and scoring gauge. */
export interface ScoreCalculationService {
  getTargetDesign(
    discipline: Discipline,
    profileId?: TargetScoringProfileId,
    scoringGaugeProfileId?: ScoringGaugeProfileId,
  ): Pick<TargetDesign, 'profileId' | 'scoringGaugeProfileId' | 'calculateScore' | 'isInnerTen'>;
}
