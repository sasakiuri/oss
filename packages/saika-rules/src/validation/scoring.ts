// SPDX-License-Identifier: Apache-2.0
import type { RulePack } from '../RulePackDefinition';

export function validateScoring(pack: RulePack): void {
  const { scoring, ranking } = pack.capabilities;
  const { mode, precision, minimumShotScore, maximumSeriesScore } = scoring;
  // Lane publishes the declared mode. Director checks incoming scores using the precision.
  if (mode !== 'DECIMAL' && mode !== 'RING') throw new Error('Unsupported scoring.mode');
  if (precision !== (mode === 'DECIMAL' ? 1 : 0)) throw new Error('scoring.precision must match scoring.mode');

  const scale = 10 ** precision;
  if (!Number.isFinite(minimumShotScore) || !Number.isSafeInteger(minimumShotScore * scale) || minimumShotScore < 0) {
    throw new Error('scoring.minimumShotScore must be a non-negative score at the declared precision');
  }
  if (
    !Number.isFinite(maximumSeriesScore) ||
    !Number.isSafeInteger(maximumSeriesScore * scale) ||
    maximumSeriesScore <= 0 ||
    maximumSeriesScore < minimumShotScore
  ) {
    throw new Error(
      'scoring.maximumSeriesScore must be positive at the declared precision and cover the minimum shot score',
    );
  }

  const strategy =
    pack.round === 'FINAL' ? 'FINAL_SCORE' : mode === 'DECIMAL' ? 'ISSF_6_15_1_DECIMAL_RIFLE' : 'ISSF_6_15_1_FULL_RING';
  if (ranking.strategy !== strategy)
    throw new Error(`ranking.strategy must be ${strategy} for this round and scoring mode`);
}
