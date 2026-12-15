import { CaseHoldCompetitionDataGuard } from '@/main/shared-infra/operations/CaseHoldCompetitionDataGuard';

import type { IRangeInterruptionRepository } from '../domain/IRangeInterruptionRepository';
import { getRangeInterruptionState, type RangeInterruptionEntry } from '../domain/RangeInterruptionEntry';

/** Holds competition data while an interruption record of the competition is not closed or void. */
export class InterruptionCompetitionDataGuard extends CaseHoldCompetitionDataGuard<RangeInterruptionEntry> {
  constructor(repository: IRangeInterruptionRepository) {
    super(
      repository,
      (entries) => getRangeInterruptionState(entries).dataHoldActive,
      (references, operation) =>
        `Range interruption ${references} is not closed; finish its audit record before ${operation}`,
    );
  }
}
