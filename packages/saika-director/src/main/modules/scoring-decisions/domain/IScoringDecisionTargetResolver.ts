import type { ResultScope } from '@/shared/ipc/contracts';
import type { ScoringDecisionTarget } from './ScoringDecision';

export interface ScoringDecisionTargetSnapshot extends ScoringDecisionTarget {
  /** Number of recorded series available for post-event aggregate decisions. */
  readonly filedSeriesCount: number | null;
  readonly seriesShotCounts: readonly number[];
}

/** Port used by the decision ledger to resolve a mutable result record into a stable target. */
export interface IScoringDecisionTargetResolver {
  resolve(resultId: string, resultScope: ResultScope): Promise<ScoringDecisionTargetSnapshot | null>;
}
