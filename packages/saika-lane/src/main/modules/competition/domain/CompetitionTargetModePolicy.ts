// SPDX-License-Identifier: Apache-2.0
import type { LaneInterruptionRecord } from '@/main/modules/competition-interruption/domain/LaneInterruptionRecord';
import type { Shot } from '@/main/modules/session/domain/Shot';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

import {
  isAthleteTargetSwitchSeries,
  resolveCompetitionShotMode,
  type ReportedShotMode,
} from './CompetitionShotModePolicy';
import type { SeriesDefinition, StageDefinition } from './CompetitionTypeDefinition';
import type { Phase } from './Phase';

interface TargetModeState {
  readonly id: string;
  readonly phase: Phase;
  readonly currentStageIndex: number;
  readonly currentSeriesIndex: number;
  readonly currentStageConfig: StageDefinition;
  readonly currentSeriesConfig: SeriesDefinition;
  readonly seriesShotCount: number;
  readonly athleteTargetMode?: ReportedShotMode | null;
}

export type TargetModeShot = Pick<Shot, 'competitionContext' | 'mode'>;
export type TargetModeInterruption = Pick<
  LaneInterruptionRecord,
  'competitionId' | 'status' | 'unlimitedSightingShots'
>;

export interface AthleteTargetPosition {
  competitionId: string;
  stageIndex: number;
  seriesIndex: number;
}

export interface AthleteTargetSelection extends AthleteTargetPosition {
  mode: ReportedShotMode;
}

export interface CompetitionTargetMode {
  effective: ReportedShotMode;
  officialSighting: boolean;
  sightingRequired: boolean;
  athleteTargetControl: {
    officialSighting: boolean;
    sightingAllowed: boolean;
    matchAllowed: boolean;
    matchUnavailableReason: 'SIGHTING_REQUIRED' | null;
    selected: ReportedShotMode | null;
    effective: ReportedShotMode;
  } | null;
}

function isCurrentSeries(state: TargetModeState, position: AthleteTargetPosition): boolean {
  return (
    position.competitionId === state.id &&
    position.stageIndex === state.currentStageIndex &&
    position.seriesIndex === state.currentSeriesIndex
  );
}

/** The latest observation sets the mode. An earlier sighting still satisfies the sighting requirement. */
function seriesObservations(state: TargetModeState, shots: readonly TargetModeShot[]) {
  let latest: ReportedShotMode | undefined;
  let sawSighting = false;
  for (const shot of shots) {
    const context = shot.competitionContext;
    if (context?.athleteModeObserved !== true || !isCurrentSeries(state, context)) continue;
    latest = shot.mode.value;
    sawSighting ||= latest === 'SIGHTING';
  }
  return { latest, sawSighting };
}

/** One target-mode policy for device restoration/sends and Lane/Vista presentation. */
export function resolveCompetitionTargetMode(
  state: TargetModeState,
  shots: readonly TargetModeShot[],
  interruption: TargetModeInterruption | null,
): CompetitionTargetMode {
  const stage = state.currentStageConfig;
  const series = state.currentSeriesConfig;
  const officialSighting =
    state.phase === 'ACTIVE' &&
    interruption?.competitionId === state.id &&
    (interruption.status === 'SIGHTING' ||
      (interruption.status === 'RESUME_PENDING' && interruption.unlimitedSightingShots === true));
  const { latest, sawSighting } = seriesObservations(state, shots);
  const sightingRequired =
    state.phase === 'ACTIVE' &&
    isAthleteTargetSwitchSeries(stage, series) &&
    state.seriesShotCount === 0 &&
    !officialSighting &&
    state.athleteTargetMode == null &&
    !sawSighting;
  const effective = officialSighting
    ? 'SIGHTING'
    : resolveCompetitionShotMode(
        stage,
        series,
        latest,
        state.seriesShotCount,
        state.athleteTargetMode,
        sightingRequired,
      ).mode;
  return {
    effective,
    officialSighting,
    sightingRequired,
    athleteTargetControl:
      state.phase === 'ACTIVE' && series.targetModeControl === 'ATHLETE'
        ? {
            officialSighting,
            sightingAllowed:
              !officialSighting &&
              resolveCompetitionShotMode(stage, series, 'SIGHTING', state.seriesShotCount, 'SIGHTING', sightingRequired)
                .mode === 'SIGHTING',
            matchAllowed:
              !officialSighting &&
              !sightingRequired &&
              resolveCompetitionShotMode(stage, series, 'MATCH', state.seriesShotCount, 'MATCH', sightingRequired)
                .mode === 'MATCH',
            matchUnavailableReason: sightingRequired ? 'SIGHTING_REQUIRED' : null,
            selected: state.athleteTargetMode ?? null,
            effective,
          }
        : null,
  };
}

function assertActiveSeries(state: TargetModeState, position: AthleteTargetPosition): void {
  if (!isCurrentSeries(state, position)) throw ErrorCatalog.createError('ATHLETE_TARGET_CONTEXT_CHANGED');
  if (state.phase !== 'ACTIVE') throw ErrorCatalog.createError('ATHLETE_TARGET_NOT_ACTIVE');
}

export function assertAthleteSelection(
  state: TargetModeState,
  input: AthleteTargetSelection,
  shots: readonly TargetModeShot[],
  interruption: TargetModeInterruption | null,
): void {
  assertActiveSeries(state, input);
  const control =
    state.currentSeriesConfig.targetModeControl === 'ATHLETE'
      ? resolveCompetitionTargetMode(state, shots, interruption).athleteTargetControl
      : null;
  if (!control) throw ErrorCatalog.createError('ATHLETE_TARGET_NOT_CONTROLLED');
  if (control.officialSighting) throw ErrorCatalog.createError('ATHLETE_TARGET_OFFICIAL_SIGHTING');
  if (input.mode === 'MATCH' && control.matchUnavailableReason === 'SIGHTING_REQUIRED') {
    throw ErrorCatalog.createError('ATHLETE_SIGHTING_REQUIRED');
  }
  if (input.mode === 'SIGHTING' ? !control.sightingAllowed : !control.matchAllowed) {
    throw ErrorCatalog.createError(input.mode === 'SIGHTING' ? 'ATHLETE_SIGHTING_CLOSED' : 'ATHLETE_MATCH_UNAVAILABLE');
  }
}

/** An official reset is available only in a scored series that lets the athlete switch targets. */
export function assertSightingReset(state: TargetModeState, position: AthleteTargetPosition): void {
  assertActiveSeries(state, position);
  if (!isAthleteTargetSwitchSeries(state.currentStageConfig, state.currentSeriesConfig))
    throw ErrorCatalog.createError('ATHLETE_TARGET_NOT_CONTROLLED');
}
