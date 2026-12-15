import type { ResultScope } from '@/shared/ipc/contracts';
import type { IEventDefinitionReader } from '@/main/modules/championship';
import type { IScoringDecisionTargetResolver, ScoringDecisionTargetSnapshot } from '@/main/modules/scoring-decisions';
import { getAvailableSeriesShotCounts, getMatchSeriesShotCounts } from '@/shared/competitionTypes';

import type { IFinalResultRepository } from '../domain/IFinalResultRepository';
import type { IResultRepository } from '../domain/IResultRepository';

/** Results-side adapter that keeps result model differences out of the decision ledger. */
export class ScoringDecisionTargetResolver implements IScoringDecisionTargetResolver {
  constructor(
    private readonly events: Pick<IEventDefinitionReader, 'get'>,
    private readonly qualificationResults: IResultRepository,
    private readonly finalResults: IFinalResultRepository,
  ) {}

  async resolve(resultId: string, resultScope: ResultScope): Promise<ScoringDecisionTargetSnapshot | null> {
    if (resultScope === 'QUALIFICATION') return this.resolveQualification(resultId);
    return this.resolveFinal(resultId);
  }

  private resolveQualification(resultId: string): ScoringDecisionTargetSnapshot | null {
    const result = this.qualificationResults.findById(resultId);
    if (!result) return null;
    const seriesCount = result.seriesScores.length;
    if (seriesCount === 0 && result.shots.length > 0) throw new Error('Qualification result has shots without series');
    const nominalSeriesSize = seriesCount > 0 ? Math.ceil(result.shots.length / seriesCount) : 0;
    const declaredCounts =
      result.shots.length === 0 ? [] : Array.from({ length: seriesCount }, () => nominalSeriesSize);

    return {
      eventId: result.eventId.value,
      participantId: result.participantId.value,
      relayNumber: result.relayNumber,
      resultScope: 'QUALIFICATION',
      resultIdAtDecision: result.id.value,
      sourceCompetitionId: result.sourceCompetitionId,
      filedSeriesCount: seriesCount,
      seriesShotCounts: getAvailableSeriesShotCounts(declaredCounts, result.shots.length),
    };
  }

  private resolveFinal(resultId: string): ScoringDecisionTargetSnapshot | null {
    const result = this.finalResults.findById(resultId);
    if (!result) return null;
    const definition = this.events.get(result.eventId.value);
    const seriesShotCounts = getAvailableSeriesShotCounts(
      getMatchSeriesShotCounts(definition),
      result.stage1Shots.length + result.stage2Shots.length,
    );

    return {
      eventId: result.eventId.value,
      participantId: result.participantId.value,
      relayNumber: 1,
      resultScope: 'FINAL',
      resultIdAtDecision: result.id.value,
      sourceCompetitionId: null,
      filedSeriesCount: result.status === 'in_progress' ? null : seriesShotCounts.length,
      seriesShotCounts,
    };
  }
}
