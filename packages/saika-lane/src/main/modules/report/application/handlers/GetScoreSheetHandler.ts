// SPDX-License-Identifier: Apache-2.0
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { QueryHandler } from '@/main/shared-infra/cqrs';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import type { Discipline, ScoreSheetDto, ScoreSheetSeriesDto, ScoreSheetShotDto } from '@/shared/ipc/contracts';

import type { GetScoreSheetInput } from '../tokens';

const SIGHTING_SHOTS_PER_PRINT_SERIES = 10;

/**
 * createGetScoreSheetHandler (score sheet retrieval handler factory)
 *
 * @param sessionRepo - Session repository
 * @param laneIdentity - This Lane's saved identity (used to retrieve lane number)
 * @returns QueryHandler
 */
export function createGetScoreSheetHandler(
  sessionRepo: ISessionRepository,
  laneIdentity: Pick<LaneIdentity, 'laneNumber'>,
): QueryHandler<GetScoreSheetInput, ScoreSheetDto> {
  return async (input) => {
    const session = await sessionRepo.findById(input.sessionId);

    if (!session) {
      throw ErrorCatalog.createError('SESSION_NOT_FOUND');
    }

    // Retrieve lane number from user preferences
    const laneNumber = laneIdentity.laneNumber() ?? 1;

    // Score sheets normally use match shots. Before the match stage starts,
    // preparation shots are the only recorded shots, so include them instead.
    const matchShots = session.matchShots;
    const reportShots = matchShots.length > 0 ? matchShots : session.allShots;

    // Sighting shots all have seriesNumber 0; split them into ten-shot print series.
    // Match shots retain their recorded series boundaries.
    const seriesMap = new Map<number, (typeof reportShots)[number][]>();
    for (const [index, shot] of reportShots.entries()) {
      const seriesNumber =
        matchShots.length > 0 ? shot.seriesNumber : Math.floor(index / SIGHTING_SHOTS_PER_PRINT_SERIES) + 1;
      const shots = seriesMap.get(seriesNumber) ?? [];
      shots.push(shot);
      seriesMap.set(seriesNumber, shots);
    }

    const series: ScoreSheetSeriesDto[] = [...seriesMap.entries()]
      .sort(([left], [right]) => left - right)
      .map(([number, shots]) => {
        const printed: ScoreSheetShotDto[] = shots.map((shot, idx) => ({
          shotNumber: idx + 1,
          value: shot.score.value,
          integerValue: Math.floor(shot.score.value / 10),
          x: shot.impactPoint?.x ?? null,
          y: shot.impactPoint?.y ?? null,
          ...(shot.targetProfileId ? { targetProfileId: shot.targetProfileId } : {}),
          ...(shot.scoringGaugeProfileId ? { scoringGaugeProfileId: shot.scoringGaugeProfileId } : {}),
        }));
        return {
          number,
          total: printed.reduce((sum, shot) => sum + shot.value, 0),
          integerTotal: printed.reduce((sum, shot) => sum + shot.integerValue, 0),
          shots: printed,
        };
      });

    // Integer total
    const totalScore = reportShots.reduce((sum, shot) => sum + shot.score.value, 0);
    const totalIntegerScore = reportShots.reduce((sum, shot) => sum + Math.floor(shot.score.value / 10), 0);

    return {
      sessionId: session.id,
      laneNumber,
      relay: 0,
      playerName: '',
      affiliation: '',
      series,
      totalScore,
      totalIntegerScore,
      disciplineName: session.discipline.displayName,
      discipline: session.discipline.value as Discipline,
    };
  };
}
