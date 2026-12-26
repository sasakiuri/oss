// SPDX-License-Identifier: Apache-2.0
import type { ReportedShotMode } from './CompetitionShotModePolicy';
import { CompetitionState } from './CompetitionState';
import type { RoundConfig } from './CompetitionTypeDefinition';
import type { Phase } from './Phase';
import { Timer } from './Timer';

/**
 * The stored form of a CompetitionState. The competition repository keeps it, and a reserve-lane transfer bundle
 * carries it, so its fields and their order stay as they are.
 */
export interface CompetitionRecord {
  id: string;
  sessionId: string;
  config: RoundConfig;
  phase: Phase;
  currentStageIndex: number;
  currentSeriesIndex: number;
  seriesShotCount: number;
  athleteTargetMode?: ReportedShotMode | null;
  timerRemaining: number;
  timerTotal: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export function toCompetitionRecord(state: CompetitionState): CompetitionRecord {
  return {
    id: state.id,
    sessionId: state.sessionId,
    config: state.config,
    phase: state.phase,
    currentStageIndex: state.currentStageIndex,
    currentSeriesIndex: state.currentSeriesIndex,
    seriesShotCount: state.seriesShotCount,
    athleteTargetMode: state.athleteTargetMode,
    timerRemaining: state.timer.remainingSeconds,
    timerTotal: state.timer.totalSeconds,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
  };
}

export function fromCompetitionRecord(record: CompetitionRecord): CompetitionState {
  return CompetitionState.reconstruct({
    id: record.id,
    sessionId: record.sessionId,
    config: record.config,
    phase: record.phase,
    currentStageIndex: record.currentStageIndex,
    currentSeriesIndex: record.currentSeriesIndex,
    seriesShotCount: record.seriesShotCount,
    athleteTargetMode: record.athleteTargetMode,
    timer: Timer.reconstruct(record.timerRemaining, record.timerTotal),
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
  });
}
