// SPDX-License-Identifier: Apache-2.0
import { requireCompetition } from '@/main/modules/competition/application/requireCompetition';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { QueryHandler } from '@/main/shared-infra/cqrs';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import type { CompetitionStateDto } from '@/shared/ipc/contracts';

import { toCompetitionStateDto } from '../toCompetitionStateDto';
import type { GetCompetitionStateInput } from '../tokens';

/**
 * createGetCompetitionStateHandler
 *
 * Query handler factory for retrieving competition state.
 * Converts CompetitionState → CompetitionStateDto and returns it.
 */
export function createGetCompetitionStateHandler(
  competitionRepository: ICompetitionRepository,
  sessionRepository: ISessionRepository,
  interruptions: Pick<ICompetitionInterruptionControl, 'get'>,
): QueryHandler<GetCompetitionStateInput, CompetitionStateDto> {
  return async (input) => {
    const state = await requireCompetition(competitionRepository, input.competitionId);

    const session = await sessionRepository.findById(state.sessionId);
    if (!session) throw ErrorCatalog.createError('SESSION_NOT_FOUND');
    return toCompetitionStateDto(state, session.allShots, interruptions.get(state.id));
  };
}
