// SPDX-License-Identifier: Apache-2.0
export { ScoreCorrectionService } from './application/ScoreCorrectionService';
export { scoreCorrectionsModule } from './scoreCorrections.module';

export type {
  AppliedScoreCorrection,
  IAppliedScoreCorrections,
  IScoreCorrectionRepository,
} from './domain/ScoreCorrection';
