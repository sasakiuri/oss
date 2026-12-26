// SPDX-License-Identifier: Apache-2.0
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';

import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { CompetitionStateDto } from '@/shared/ipc/contracts';

import type { ICompetitionRepository } from '../domain/ICompetitionRepository';
import type { ICompetitionTimer } from '../domain/ICompetitionTimer';

import { GetCompetitionStateToken } from './tokens';

/** The competition state as the renderer reads it: the stored state and whether its clock runs now. */
export function createCompetitionStateReader(
  queryBus: Pick<QueryBus, 'execute'>,
  timerService: Pick<ICompetitionTimer, 'sample'>,
): (competitionId: string) => Promise<CompetitionStateDto> {
  return async (competitionId) => {
    const state = await queryBus.execute(GetCompetitionStateToken, { competitionId });
    return { ...state, timer: { ...state.timer, running: timerService.sample(state.id)?.running === true } };
  };
}

/**
 * Announces the competition the Lane screen shows (the active one, else the one that finished last) as one
 * `CompetitionStateChanged` after each change of its progress, interruption, athlete target mode or shots. Changes that
 * arrive before a read starts are covered by that read; the clock's ticks travel separately. Returns the unsubscribe.
 */
export function followCompetitionState(deps: {
  eventBus: IEventBus;
  competitions: Pick<ICompetitionRepository, 'findActive'>;
  readState: (competitionId: string) => Promise<CompetitionStateDto>;
}): () => void {
  const { eventBus, competitions, readState } = deps;
  const reads = new SerialQueue();
  let lastNamed: string | null = null;
  let readQueued = false;

  const publish = async (): Promise<void> => {
    readQueued = false;
    let active;
    let competitionId: string | null = null;
    let state: CompetitionStateDto;
    try {
      active = await competitions.findActive();
      competitionId = active?.id ?? lastNamed;
      if (!competitionId) return;
      state = await readState(competitionId);
    } catch (error) {
      eventBus.emit({
        type: 'CompetitionStateUnavailable',
        timestamp: Date.now(),
        aggregateId: competitionId ?? '',
        competitionId,
        activeSessionId: active?.phase === 'ACTIVE' ? active.sessionId : null,
      });
      throw error;
    }
    // Without an active competition the screen keeps the one that finished.
    if (!active && state.phase !== 'FINISHED') return;
    eventBus.emit({ type: 'CompetitionStateChanged', timestamp: Date.now(), aggregateId: state.id, state });
  };

  const changed = (competitionId?: string): void => {
    if (competitionId) lastNamed = competitionId;
    if (readQueued) return;
    readQueued = true;
    void reads.run(publish).catch((error: unknown) => {
      getLogger().error('Failed to read the competition state for the renderer', 'domain', {
        error: errorMessage(error),
      });
    });
  };
  const byCompetition = (event: { aggregateId: string }): void => changed(event.aggregateId);

  const subscriptions = [
    eventBus.on('CompetitionStarted', byCompetition),
    eventBus.on('PhaseChanged', byCompetition),
    eventBus.on('StageAdvanced', byCompetition),
    eventBus.on('SeriesCompleted', byCompetition),
    eventBus.on('CompetitionProgressChanged', byCompetition),
    eventBus.on('TimerExpired', byCompetition),
    eventBus.on('CompetitionFinished', byCompetition),
    eventBus.on('CompetitionInterruptionChanged', byCompetition),
    eventBus.on('AthleteTargetModeChanged', byCompetition),
    eventBus.on('PositionExtraNullified', (event) => changed(event.competitionId)),
    // A shot's aggregate is its session; the athlete target controls read the shots of the active competition.
    eventBus.on('ShotRecorded', () => changed()),
  ];
  return () => subscriptions.forEach((unsubscribe) => unsubscribe());
}
