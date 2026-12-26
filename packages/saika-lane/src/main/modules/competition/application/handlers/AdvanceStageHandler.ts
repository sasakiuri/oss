// SPDX-License-Identifier: Apache-2.0
import { emitPhaseChanged } from '@/main/modules/competition/application/emitPhaseChanged';
import { requireCompetition } from '@/main/modules/competition/application/requireCompetition';
import type { SessionLifecycleService } from '@/main/modules/competition/application/SessionLifecycleService';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { CommandHandler } from '@/main/shared-infra/cqrs';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import type { AdvanceStageInput } from '../tokens';

/** Advances from SERIES_COMPLETE. Entering the match stage rotates the session and clears shot data. */
export function createAdvanceStageHandler(
  competitionRepository: ICompetitionRepository,
  sessionLifecycle: SessionLifecycleService,
  eventBus: IEventBus,
): CommandHandler<AdvanceStageInput> {
  return async (input) => {
    const state = await requireCompetition(competitionRepository, input.competitionId);

    const previousPhase = state.phase;

    let newState = state.advanceToNextStage();
    if (newState.phase === 'STAGE_ENTERED' && newState.currentStageConfig.requiresNewSession) {
      const sessionId = await sessionLifecycle.rotateSession(state.sessionId);
      newState = newState.withSessionId(sessionId);
    }
    await competitionRepository.save(newState);

    if (newState.phase === 'FINISHED') {
      await sessionLifecycle.finishCompetition(newState);
    } else if (newState.phase === 'STAGE_ENTERED') {
      eventBus.emit({
        type: 'StageAdvanced',
        timestamp: Date.now(),
        aggregateId: newState.id,
        previousStageIndex: state.currentStageIndex,
        newStageIndex: newState.currentStageIndex,
        stageName: newState.currentStageConfig.name,
        scored: newState.currentStageConfig.scored,
      });
    }

    // Publish the phase after the session lifecycle event.
    emitPhaseChanged(eventBus, newState, previousPhase);
  };
}
