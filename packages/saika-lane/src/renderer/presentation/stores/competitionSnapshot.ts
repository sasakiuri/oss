// SPDX-License-Identifier: MIT
/** Applies main's competition state to the renderer and reads or changes it on request. */
import { competitionService } from '@/renderer/services/competitionService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { CompetitionStateDto } from '@/shared/ipc/contracts';

import { useCompetitionStore } from './competitionStore';
import { logRendererError } from './logStore';
import { useSessionStore } from './sessionStore';

/** Counts announced states and ended subscriptions; a reply is applied only while no newer state arrived. */
let revision = 0;

const NO_COMPETITION = { competitionId: null, phase: 'IDLE', stageIndex: 0, seriesIndex: 0, scored: false } as const;

/**
 * Applies a competition state with the two session rules that depend on how it changed: a new unscored stage, or
 * the start of a run, starts a new Preparation series at the next shot, and counted progress of the running series
 * clears the extra-shot notice.
 */
function apply(next: CompetitionStateDto): void {
  const current = useCompetitionStore.getState();
  const previous = current.competitionId === next.id ? current : NO_COMPETITION;
  const session = useSessionStore.getState();
  if (
    !next.scored &&
    (next.currentStageIndex !== previous.stageIndex ||
      previous.scored ||
      (previous.phase === 'IDLE' && next.phase === 'ACTIVE'))
  ) {
    session.setCurrentSeriesStartIndex(session.shots.length);
  }
  if (
    current.competitionId === next.id &&
    current.phase === 'ACTIVE' &&
    next.phase === 'ACTIVE' &&
    (current.seriesShotCount !== next.seriesShotCount ||
      current.stageIndex !== next.currentStageIndex ||
      current.seriesIndex !== next.currentSeriesIndex)
  ) {
    session.clearNullificationMessage();
  }
  current.applySnapshot(next);
}

/** Applies the competition state main announced; it supersedes replies of reads started before it. */
export function applyCompetitionState(next: CompetitionStateDto): void {
  revision += 1;
  apply(next);
}

/**
 * Keep the last successful position and clock. If a new run has started, only its current session
 * can name a different competition to retry.
 */
export function applyCompetitionStateFailure({
  competitionId,
  activeSessionId,
}: {
  competitionId: string | null;
  activeSessionId: string | null;
}): void {
  const current = useCompetitionStore.getState();
  const activeHere = activeSessionId !== null && activeSessionId === useSessionStore.getState().currentSessionId;
  const running = current.retryCompetitionId ?? (current.phase === 'ACTIVE' ? current.competitionId : null);
  const id = competitionId ?? running;
  if (!id || (!activeHere && id !== running)) return;
  revision += 1;
  useCompetitionStore.setState({
    athleteTargetControl: null,
    athleteTargetControlPending: false,
    athleteTargetControlLoaded: false,
    retryCompetitionId: id,
  });
}

/** Drops the replies of reads still running, as when the subscription ends. */
export function invalidateCompetitionStateReads(): void {
  revision += 1;
  useCompetitionStore.getState().setAthleteTargetControlPending(false);
}

function reportFailure(error: unknown): void {
  logRendererError('athlete-target-error', `Failed to update athlete target mode: ${errorMessage(error)}`);
}

/** Reads the running competition again; target controls not loaded yet show as loading until the reply. */
async function reload(): Promise<void> {
  const current = useCompetitionStore.getState();
  const competitionId = current.retryCompetitionId ?? current.competitionId;
  const { athleteTargetControlLoaded } = current;
  if (!competitionId) return;
  const started = ++revision;
  if (!athleteTargetControlLoaded) useCompetitionStore.getState().setAthleteTargetControlPending(true);
  try {
    const state = await competitionService.getCompetitionState({ competitionId });
    const latest = useCompetitionStore.getState();
    if (
      started === revision &&
      competitionId === state.id &&
      (latest.retryCompetitionId ?? latest.competitionId) === state.id
    )
      apply(state);
  } catch (error) {
    if (started === revision) reportFailure(error);
  } finally {
    if (started === revision) useCompetitionStore.getState().setAthleteTargetControlPending(false);
  }
}

/** Reads the competition again while the running series has no target controls and no read is pending. */
export async function retryAthleteTargetControl(): Promise<void> {
  const current = useCompetitionStore.getState();
  if (
    (current.phase === 'ACTIVE' || current.retryCompetitionId !== null) &&
    !current.athleteTargetControlLoaded &&
    !current.athleteTargetControlPending
  )
    await reload();
}

/**
 * Selects the athlete's target mode for the running series and applies main's answer unless a newer state was
 * announced meanwhile. On a refusal the state is read again, since the series may have moved on.
 */
export async function selectAthleteTargetMode(mode: 'SIGHTING' | 'MATCH'): Promise<void> {
  const expected = useCompetitionStore.getState();
  if (!expected.competitionId || expected.phase !== 'ACTIVE') return;
  const position = {
    competitionId: expected.competitionId,
    stageIndex: expected.stageIndex,
    seriesIndex: expected.seriesIndex,
  };
  const started = ++revision;
  try {
    const state = await competitionService.setAthleteTargetMode({ ...position, mode });
    const current = useCompetitionStore.getState();
    if (
      current.competitionId === position.competitionId &&
      current.stageIndex === position.stageIndex &&
      current.seriesIndex === position.seriesIndex
    )
      useSessionStore.getState().clearTargetResetNotice();
    if (started === revision && current.competitionId === state.id) apply(state);
  } catch (error) {
    if (started !== revision) return;
    reportFailure(error);
    applyCompetitionStateFailure({ competitionId: position.competitionId, activeSessionId: null });
    await reload();
  }
}
