import type { ResultScope } from '@/shared/ipc/contracts';
import type { IEventDefinitionReader } from '@/main/modules/championship';
import type { IScoringDecisionTargetResolver, ScoringDecisionTargetSnapshot } from '@/main/modules/scoring-decisions';
import { getAvailableSeriesShotCounts } from '@/shared/competitionTypes';

import { finalSeriesLayout, qualificationSeriesLayout } from '../domain/FiledSeriesLayout';
import type { IFinalResultRepository } from '../domain/IFinalResultRepository';
import type { IResultRepository } from '../domain/IResultRepository';

/** Results-side adapter that keeps result model differences out of the decision ledger. */
export class ScoringDecisionTargetResolver implements IScoringDecisionTargetResolver {
  constructor(
    private readonly events: Pick<IEventDefinitionReader, 'get'>,
    private readonly qualificationResults: Pick<IResultRepository, 'findById'>,
    private readonly finalResults: Pick<IFinalResultRepository, 'findById'>,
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
    const layout = qualificationSeriesLayout(result, this.events.get(result.eventId.value));
    // A decision addresses an irregular row in the series it is read in, the last one cut to the shots it holds.
    const seriesShotCounts = !layout.irregular
      ? [...layout.seriesShotCounts]
      : result.shots.length === 0
        ? []
        : getAvailableSeriesShotCounts(
            result.seriesScores.map(() => layout.readShotsPerSeries),
            result.shots.length,
          );

    return {
      eventId: result.eventId.value,
      participantId: result.participantId.value,
      relayNumber: result.relayNumber,
      resultScope: 'QUALIFICATION',
      resultIdAtDecision: result.id.value,
      sourceCompetitionId: result.sourceCompetitionId,
      filedSeriesCount: seriesCount,
      seriesShotCounts,
    };
  }

  private resolveFinal(resultId: string): ScoringDecisionTargetSnapshot | null {
    const result = this.finalResults.findById(resultId);
    if (!result) return null;
    const seriesShotCounts = finalSeriesLayout(this.events.get(result.eventId.value), result);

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
