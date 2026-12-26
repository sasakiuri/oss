// SPDX-License-Identifier: Apache-2.0
import type { ScoreCorrectionBasis } from '@/main/modules/results';
import type { IScoreCorrectionCaseSource, ScoreCorrectionEvidence } from '../domain/ScoreCorrection';

/** Each provider supplies its own evidence and validation, bound to the decision it offered. */
export class CompositeScoreCorrectionCaseSource implements IScoreCorrectionCaseSource {
  constructor(
    private readonly sources: readonly { list(basis: ScoreCorrectionBasis): readonly ScoreCorrectionEvidence[] }[],
  ) {}
  load(basis: ScoreCorrectionBasis) {
    const candidates = this.sources.flatMap((source) => source.list(basis));
    return {
      options: candidates.map((item) => item.option),
      select(caseId: string, decisionId: string) {
        const matches = candidates.filter(({ option }) => option.id === caseId && option.decisionId === decisionId);
        if (matches.length !== 1) throw new Error('Select one current Jury decision linked to this result');
        return matches[0]!;
      },
    };
  }
}
