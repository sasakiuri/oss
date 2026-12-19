import type { RelayAthleteLifecycleAssessmentDto } from './ipc/contracts';
type ReleaseItem = Pick<
  RelayAthleteLifecycleAssessmentDto['items'][number],
  'requirement' | 'alternativeGroup' | 'confirmed'
>;

/** Evaluate the checks already selected for one athlete. */
export function releasePrerequisitesMet(athleteItems: readonly ReleaseItem[]): boolean {
  return (
    athleteItems.some((item) => item.requirement === 'FIREARM_UNLOADED_SAFETY_FLAG_VERIFIED' && item.confirmed) &&
    athleteItems.some((item) => item.alternativeGroup === 'PRINTOUT_IDENTIFIED' && item.confirmed)
  );
}
