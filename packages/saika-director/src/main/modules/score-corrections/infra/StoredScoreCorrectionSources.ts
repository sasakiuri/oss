// SPDX-License-Identifier: Apache-2.0
import type { ResultScope } from '@/shared/ipc/contracts';
import type { IEventDefinitionReader } from '@/main/modules/championship';
import {
  finalCorrectionBasis,
  finalSeriesLayout,
  filedResultUnitIssues,
  qualificationCorrectionBasis,
  qualificationSeriesLayout,
  type IFinalResultRepository,
  type IResultRepository,
  type IQualificationScoreOverlaySource,
  type ScoreCorrectionBasis,
} from '@/main/modules/results';
import { getTargetExaminationState, type ITargetExaminationRepository } from '@/main/modules/target-examinations';

import type { IScoreCorrectionTargetSource, ScoreCorrectionEvidence } from '../domain/ScoreCorrection';
import { sha256Json } from '@/main/domain/sha256Json';

export class StoredScoreCorrectionTargetSource implements IScoreCorrectionTargetSource {
  constructor(
    private readonly qualifications: IResultRepository,
    private readonly finals: IFinalResultRepository,
    private readonly definitions: Pick<IEventDefinitionReader, 'find'>,
    private readonly qualificationOverlays: IQualificationScoreOverlaySource,
  ) {}
  resolve(resultId: string, scope: ResultScope) {
    const qualification = scope === 'QUALIFICATION' ? this.qualifications.findById(resultId) : null;
    const final = scope === 'FINAL' ? this.finals.findById(resultId) : null;
    const result = qualification ?? final;
    if (!result) throw new Error('Source result not found');
    const definition = this.definitions.find(result.eventId.value);
    if (!definition) throw new Error('Result event not found');
    const basis = qualification
      ? qualificationCorrectionBasis(
          qualification,
          this.qualificationOverlays.forResult(qualification),
          qualificationSeriesLayout(qualification, definition),
        )
      : finalCorrectionBasis(final!, finalSeriesLayout(definition, final!));
    if (
      !basis.shots.length ||
      basis.seriesShotCounts.some((count) => !Number.isInteger(count) || count < 1) ||
      basis.seriesShotCounts.reduce((sum, count) => sum + count, 0) !== basis.shots.length
    )
      throw new Error('Reconcile the complete source shot layout first');
    const scoring =
      definition.resultProjection?.type === 'HIT_MISS'
        ? ('HIT_MISS' as const)
        : definition.scoring.precision === 0
          ? ('RING' as const)
          : ('DECIMAL' as const);
    return { basis: { ...basis, issues: [...basis.issues, ...filedResultUnitIssues(result, definition)] }, scoring };
  }
}

/** Uses explicit scope links and an immutable Jury decision, never athlete-name matching. */
export class ExaminationScoreCorrectionCaseSource {
  constructor(private readonly examinations: ITargetExaminationRepository) {}
  list(basis: ScoreCorrectionBasis): ScoreCorrectionEvidence[] {
    const cases = new Map(
      this.examinations.findCasesByScope({ scopeType: 'EVENT', scopeId: basis.eventId }).map((item) => [item.id, item]),
    );
    if (basis.competitionId)
      for (const item of this.examinations.findCasesByScope({ scopeType: 'COMPETITION', scopeId: basis.competitionId }))
        cases.set(item.id, item);
    const byCase = this.examinations.findEntriesByCaseIds([...cases.keys()]);
    return [...cases.values()].flatMap((item) => {
      const entries = byCase.get(item.id) ?? [];
      if (getTargetExaminationState(entries).status === 'VOID') return [];
      const decision = entries.filter((entry) => entry.type === 'DECISION').at(-1);
      if (!decision) return [];
      return [
        {
          option: { id: item.id, summary: item.summary, decisionId: decision.id, decision: decision.statement },
          revision: () =>
            sha256Json({
              case: item,
              decision,
              evidence: this.examinations.findEvidenceByCaseIds([item.id]).get(item.id) ?? [],
            }),
        },
      ];
    });
  }
}
