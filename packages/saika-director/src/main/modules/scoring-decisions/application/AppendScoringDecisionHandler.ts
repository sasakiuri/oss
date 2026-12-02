import { isDeepStrictEqual } from 'node:util';

import { isAggregateDeduction } from '@/shared/scoringDecisionTargets';
import { getSeriesIndexForShot } from '@/shared/competitionTypes';
import type { AddScoringDecisionPayload, ScoringDecisionDto } from '@/shared/ipc/contracts';
import type { IScoringDecisionRepository } from '../domain/IScoringDecisionRepository';
import type {
  IScoringDecisionTargetResolver,
  ScoringDecisionTargetSnapshot,
} from '../domain/IScoringDecisionTargetResolver';
import { ScoringDecision } from '../domain/ScoringDecision';
import { toScoringDecisionDto } from './toScoringDecisionDto';
import { allowAllScoringDecisions, type IScoringDecisionAdmissionPolicy } from './ScoringDecisionAdmissionPolicy';

export class AppendScoringDecisionHandler {
  constructor(
    private readonly decisions: IScoringDecisionRepository,
    private readonly targets: IScoringDecisionTargetResolver,
    private readonly admissionPolicy: IScoringDecisionAdmissionPolicy = allowAllScoringDecisions,
  ) {}

  async execute(input: AddScoringDecisionPayload): Promise<ScoringDecisionDto> {
    const target = await this.targets.resolve(input.resultId, input.resultScope);
    if (!target) throw new Error(`${formatScope(input.resultScope)} result ${input.resultId} was not found`);

    this.admissionPolicy.assertAllowed(input, target);
    validateTargetBounds(input, target);
    const aggregate = isAggregateDeduction(input.applicationPolicy);
    if (aggregate && !input.decisionId) throw new Error('An aggregate deduction requires a decision ID for retry');
    const id = aggregate ? input.decisionId : undefined;
    const existing = id ? this.decisions.findById(id) : null;
    const decision = ScoringDecision.create({
      ...target,
      id,
      decidedAt: existing?.decidedAt,
      type: input.type,
      applicationPolicy: input.applicationPolicy,
      pointsX10: input.pointsX10,
      seriesIndex: input.seriesIndex,
      shotIndex: input.shotIndex,
      classificationCode: input.classificationCode,
      ruleReference: input.ruleReference,
      incidentReportNumber: input.incidentReportNumber,
      publicRemark: input.publicRemark,
      internalNote: input.internalNote,
      officialName: input.officialName,
    });
    if (existing) {
      if (!isDeepStrictEqual(existing, decision)) throw new Error('Decision ID already belongs to a different filing');
      const history = this.decisions.findByTarget(
        target.eventId,
        target.participantId,
        target.relayNumber,
        target.resultScope,
      );
      return toScoringDecisionDto(existing, !history.some((entry) => entry.reversesDecisionId === id));
    }
    this.decisions.append(decision);
    return toScoringDecisionDto(decision, true);
  }
}

function validateTargetBounds(
  input: AddScoringDecisionPayload,
  { seriesShotCounts, filedSeriesCount }: ScoringDecisionTargetSnapshot,
): void {
  const seriesCount = isAggregateDeduction(input.applicationPolicy) ? filedSeriesCount : seriesShotCounts.length;
  if (seriesCount === null) throw new Error('Aggregate deductions require a completed result.');
  const shotCount = seriesShotCounts.reduce((sum, count) => sum + count, 0);
  if (input.seriesIndex !== undefined && input.seriesIndex >= seriesCount) {
    throw new Error(`Series ${input.seriesIndex + 1} is outside this result`);
  }
  if (input.shotIndex !== undefined && input.shotIndex >= shotCount) {
    throw new Error(`Shot ${input.shotIndex + 1} is outside this result`);
  }
  if (
    input.applicationPolicy === 'SPECIFIC_SHOT' &&
    input.seriesIndex !== undefined &&
    input.shotIndex !== undefined &&
    seriesCount > 0 &&
    getSeriesIndexForShot(seriesShotCounts, input.shotIndex) !== input.seriesIndex
  ) {
    throw new Error(`Shot ${input.shotIndex + 1} does not belong to series ${input.seriesIndex + 1}`);
  }
}

function formatScope(scope: AddScoringDecisionPayload['resultScope']): string {
  return scope === 'FINAL' ? 'Final' : 'Qualification';
}
