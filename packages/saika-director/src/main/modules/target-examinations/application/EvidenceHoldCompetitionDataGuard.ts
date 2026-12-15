import { CaseHoldCompetitionDataGuard } from '@/main/shared-infra/operations/CaseHoldCompetitionDataGuard';

import type { ITargetExaminationRepository } from '../domain/ITargetExaminationRepository';
import { getTargetExaminationState, type TargetExaminationEntry } from '../domain/TargetExaminationEntry';

/** Holds competition data while a target examination of the competition keeps an evidence hold. */
export class EvidenceHoldCompetitionDataGuard extends CaseHoldCompetitionDataGuard<TargetExaminationEntry> {
  constructor(repository: ITargetExaminationRepository) {
    super(
      repository,
      (entries) => getTargetExaminationState(entries).evidenceHoldActive,
      (references, operation) =>
        `Evidence hold is active for target examination ${references}; record authorization and release the hold before ${operation}`,
    );
  }
}
