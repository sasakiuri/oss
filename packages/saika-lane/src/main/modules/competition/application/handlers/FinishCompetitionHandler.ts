// SPDX-License-Identifier: Apache-2.0
import { emitPhaseChanged } from '@/main/modules/competition/application/emitPhaseChanged';
import { requireCompetition } from '@/main/modules/competition/application/requireCompetition';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { CommandHandler } from '@/main/shared-infra/cqrs';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import type { SessionLifecycleService } from '../SessionLifecycleService';
import type { FinishCompetitionInput } from '../tokens';

/**
 * createFinishCompetitionHandler
 *
 * Handler factory for the finish competition command.
 * Transitions CompetitionState to FINISHED and also finishes the Session.
 */
export function createFinishCompetitionHandler(
  competitionRepository: ICompetitionRepository,
  sessionLifecycle: SessionLifecycleService,
  eventBus: IEventBus,
): CommandHandler<FinishCompetitionInput> {
  return async (input) => {
    const state = await requireCompetition(competitionRepository, input.competitionId);

    const previousPhase = state.phase;
    const newState = state.finish();
    await competitionRepository.save(newState);

    await sessionLifecycle.finishCompetition(newState);
    emitPhaseChanged(eventBus, newState, previousPhase);
  };
}
