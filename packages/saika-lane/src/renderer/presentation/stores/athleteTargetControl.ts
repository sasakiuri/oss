// SPDX-License-Identifier: MIT
import { competitionService } from '@/renderer/services/competitionService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { CompetitionStateDto } from '@/shared/ipc/contracts';

import { isSameCompetitionPosition, useCompetitionStore } from './competitionStore';
import { logRendererError } from './logStore';
import { useSessionStore } from './sessionStore';

let revision = 0;

export function invalidateAthleteTargetControl(): void {
  revision += 1;
  useCompetitionStore.getState().setAthleteTargetControlPending(false);
}

function reportFailure(error: unknown): void {
  logRendererError('athlete-target-error', `Failed to update athlete target mode: ${errorMessage(error)}`);
}

/** Orders command/query responses against newer events and current competition coordinates. */
async function load(
  request: (context: {
    competitionId: string;
    stageIndex: number;
    seriesIndex: number;
  }) => Promise<CompetitionStateDto>,
  selection = false,
): Promise<void> {
  const expected = useCompetitionStore.getState();
  const requestRevision = ++revision;
  if (!expected.competitionId || expected.phase !== 'ACTIVE') {
    expected.setAthleteTargetControlPending(false);
    return;
  }
  if (!selection && !expected.athleteTargetControlLoaded) {
    expected.setAthleteTargetControlPending(true);
  }
  try {
    const dto = await request({
      competitionId: expected.competitionId,
      stageIndex: expected.stageIndex,
      seriesIndex: expected.seriesIndex,
    });
    const current = useCompetitionStore.getState();
    if (
      selection &&
      current.competitionId === expected.competitionId &&
      current.stageIndex === expected.stageIndex &&
      current.seriesIndex === expected.seriesIndex
    )
      useSessionStore.getState().clearTargetResetNotice();
    if (requestRevision !== revision || !isSameCompetitionPosition(current, expected)) return;
    if (
      dto.id !== current.competitionId ||
      dto.phase !== current.phase ||
      dto.currentStageIndex !== current.stageIndex ||
      dto.currentSeriesIndex !== current.seriesIndex
    ) {
      current.clearAthleteTargetControl();
      return;
    }
    current.setAthleteTargetControl(dto.athleteTargetControl);
  } catch (error) {
    if (requestRevision === revision) {
      reportFailure(error);
      if (selection) await refreshAthleteTargetControl();
    }
  } finally {
    if (requestRevision === revision) useCompetitionStore.getState().setAthleteTargetControlPending(false);
  }
}

export function refreshAthleteTargetControl(): Promise<void> {
  return load(({ competitionId }) => competitionService.getCompetitionState({ competitionId }));
}

export async function retryAthleteTargetControl(): Promise<void> {
  const current = useCompetitionStore.getState();
  if (current.phase === 'ACTIVE' && !current.athleteTargetControlLoaded && !current.athleteTargetControlPending)
    await refreshAthleteTargetControl();
}

export function selectAthleteTargetMode(mode: 'SIGHTING' | 'MATCH'): Promise<void> {
  return load((context) => competitionService.setAthleteTargetMode({ ...context, mode }), true);
}
