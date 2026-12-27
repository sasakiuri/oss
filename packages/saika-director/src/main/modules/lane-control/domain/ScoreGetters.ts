// SPDX-License-Identifier: Apache-2.0
import { totalShotsBeforeStage } from '@/main/domain/roundConfig';
import type { StageDefinition } from '@/shared/competitionTypes/CompetitionTypeDefinition';
import type { LaneControlState } from './LaneControlState';
import type { Shot } from './Shot';

/** Round once after adding the actual shots, including a zero for each missed slot. */
function sum(shots: readonly Shot[]): number {
  return Math.round(shots.reduce((total, shot) => total + shot.score.value, 0) * 10) / 10;
}

function visibleShots(state: LaneControlState): readonly Shot[] {
  return state.phase === 'ACTIVE' && state.config.stages[state.stageIndex]?.type === 'preparation'
    ? state.preparationShots
    : state.matchShots;
}

function shotsInStage(state: LaneControlState, stageIndex: number): Shot[] {
  const stage = state.config.stages[stageIndex];
  if (stage?.type !== 'match') return [];
  const start = totalShotsBeforeStage(state.config, stageIndex);
  const count = stage.series.reduce((shots, series) => shots + series.shots, 0);
  return state.matchShots.slice(start, start + count);
}

/** An ordinal counts only match stages, whereas a stage index also counts preparation. */
function matchStageShots(state: LaneControlState, ordinal: number): Shot[] {
  let match = 0;
  for (const [index, stage] of state.config.stages.entries()) {
    if (stage.type !== 'match') continue;
    match++;
    if (match === ordinal) return shotsInStage(state, index);
  }
  return [];
}

function seriesStart(state: LaneControlState, stageIndex: number, seriesIndex: number): number {
  const stage = state.config.stages[stageIndex]!;
  let start = totalShotsBeforeStage(state.config, stageIndex);
  for (let i = 0; i < seriesIndex; i++) start += stage.series[i]!.shots;
  return start;
}

function currentSeriesStart(state: LaneControlState): number | undefined {
  const { stageIndex, seriesIndex } = state;
  const stage = state.config.stages[stageIndex];
  if (stage?.type !== 'match' || !stage.series[seriesIndex]) return undefined;
  return seriesStart(state, stageIndex, seriesIndex);
}

/** Keep one subtotal per configured series, including empty and not-yet-fired series. */
function seriesTotals(shots: readonly Shot[], stages: readonly StageDefinition[], start = 0): number[] {
  const totals: number[] = [];
  let offset = start;
  for (const stage of stages) {
    if (stage.type !== 'match') continue;
    for (const series of stage.series) {
      totals.push(sum(shots.slice(offset, offset + series.shots)));
      offset += series.shots;
    }
  }
  return totals;
}

export function totalScore(state: LaneControlState): number {
  return sum(state.matchShots);
}

export function stageTotal(state: LaneControlState, stageIndex: number): number {
  return sum(shotsInStage(state, stageIndex));
}

export function seriesScores_byIndex(state: LaneControlState, stageIndex: number, seriesIndex: number): number[] {
  const stage = state.config.stages[stageIndex];
  if (stage?.type !== 'match') return [];
  const start = seriesStart(state, stageIndex, seriesIndex);
  const series = stage.series[seriesIndex];
  return series ? state.matchShots.slice(start, start + series.shots).map((shot) => shot.score.value) : [];
}

export function stageSeriesScores(state: LaneControlState, stageIndex: number): number[] {
  const stage = state.config.stages[stageIndex];
  if (stage?.type !== 'match') return [];
  return seriesTotals(state.matchShots, [stage], totalShotsBeforeStage(state.config, stageIndex));
}

export function currentSeriesShotCount(state: LaneControlState): number {
  return state.matchShots.length - state.matchShotsAtSeriesStart;
}

export function remainingTime(state: LaneControlState): number {
  return state.timer?.remainingSeconds ?? 0;
}

export function seriesScores(state: LaneControlState): number[] {
  return seriesTotals(state.matchShots, state.config.stages);
}

export function lastScore(state: LaneControlState): number | null {
  return visibleShots(state).at(-1)?.score.value ?? null;
}

export function recentShots(state: LaneControlState): number[] {
  const start = currentSeriesStart(state);
  return start === undefined ? [] : state.matchShots.slice(start).map((shot) => shot.score.value);
}

export function displayShots(state: LaneControlState): Shot[] {
  return [...visibleShots(state)];
}

export function displayShotCount(state: LaneControlState): number {
  return visibleShots(state).length;
}

export function displayTotalScore(state: LaneControlState): number {
  return sum(visibleShots(state));
}

export function displaySeriesWindow(state: LaneControlState): number[] {
  // Preparation has no match-series offset. The display shows all of its shots.
  return visibleShots(state)
    .slice(currentSeriesStart(state) ?? 0)
    .map((shot) => shot.score.value);
}

export function displaySeriesScores(state: LaneControlState): number[] {
  return seriesTotals(visibleShots(state), state.config.stages);
}

export function stage1Total(state: LaneControlState): number {
  return sum(stage1Shots(state));
}

export function stage2Total(state: LaneControlState): number {
  return sum(stage2Shots(state));
}

export function stage1Shots(state: LaneControlState): Shot[] {
  return matchStageShots(state, 1);
}

export function stage2Shots(state: LaneControlState): Shot[] {
  return matchStageShots(state, 2);
}

export function allMatchShots(state: LaneControlState): Shot[] {
  return [...state.matchShots];
}
