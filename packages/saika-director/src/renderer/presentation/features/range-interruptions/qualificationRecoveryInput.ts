// SPDX-License-Identifier: Apache-2.0
import type {
  QualificationTimedTargetInterruptionRecommendationDto,
  RecordQualificationTimedTargetRecoveryDecisionPayload,
} from '@/shared/ipc/contracts';

type AuthorizedRecovery = RecordQualificationTimedTargetRecoveryDecisionPayload['authorizedRecovery'];
type SuggestedRecovery = AuthorizedRecovery | QualificationTimedTargetInterruptionRecommendationDto;
type SeriesRecovery = AuthorizedRecovery['seriesRecovery'];
type Completion = Extract<SeriesRecovery, { treatment: 'COMPLETE_REMAINING_SHOTS' }>;

interface RecoveryInput {
  extraSightingShots: string;
  sightingPauseSeconds: string;
  treatment: SeriesRecovery['treatment'];
  shotsToFire: string;
  completionMode: Completion['execution']['mode'];
  secondsPerShot: string;
}

export function qualificationRecoveryInput(suggested: SuggestedRecovery): RecoveryInput {
  const { treatment, shotsToFire, execution } = suggested.seriesRecovery;
  const sightingShots =
    'extraSighting' in suggested ? suggested.extraSighting.shots : suggested.extraSightingSeriesShots;
  return {
    extraSightingShots: String(sightingShots),
    sightingPauseSeconds: String(suggested.minimumPauseAfterSightingSeconds ?? 0),
    treatment,
    shotsToFire: String(shotsToFire),
    completionMode: execution?.mode === 'SECONDS_PER_SHOT' ? 'SECONDS_PER_SHOT' : 'FIRST_EXPOSURE_OF_NEXT_SERIES',
    secondsPerShot: String(execution?.mode === 'SECONDS_PER_SHOT' ? execution.secondsPerShot : 48),
  };
}

/** Preserve an explicit zero pause if the current recommendation or previous decision included a pause. */
export function authorizedRecoveryFrom(input: RecoveryInput, suggested: SuggestedRecovery): AuthorizedRecovery {
  const pause = Number(input.sightingPauseSeconds);
  return {
    extraSightingSeriesShots: Number(input.extraSightingShots),
    ...(suggested.minimumPauseAfterSightingSeconds !== undefined || pause > 0
      ? { minimumPauseAfterSightingSeconds: pause }
      : {}),
    seriesRecovery: seriesRecoveryFrom(input),
  };
}

function seriesRecoveryFrom(input: RecoveryInput): SeriesRecovery {
  const { treatment, completionMode } = input;
  const shotsToFire = Number(input.shotsToFire);
  switch (treatment) {
    case 'KEEP_RECORDED_SERIES':
      return { treatment, shotsToFire: 0, execution: null };
    case 'ANNUL_AND_REPEAT':
      return { treatment, shotsToFire, execution: { mode: 'SAME_TIMED_TARGET_PROGRAM' } };
    case 'COMPLETE_REMAINING_SHOTS': {
      if (completionMode === 'FIRST_EXPOSURE_OF_NEXT_SERIES') {
        return { treatment, shotsToFire, execution: { mode: completionMode } };
      }
      const secondsPerShot = Number(input.secondsPerShot);
      return {
        treatment,
        shotsToFire,
        execution: { mode: completionMode, secondsPerShot, totalSeconds: secondsPerShot * shotsToFire },
      };
    }
  }
}
