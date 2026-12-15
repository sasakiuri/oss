import type {
  FinalRecoveryCase,
  FinalRecoveryEntry,
  FinalRecoveryProcedureProfile,
  FinalRecoveryRemedy,
} from './FinalRecoveryCase';

/** The decisions in force in a recovery case: its latest Jury ruling, remedy authorization and completion. */
export interface FinalRecoveryDecisions {
  readonly ruling: FinalRecoveryEntry | undefined;
  readonly authorization: FinalRecoveryEntry | undefined;
  readonly completion: FinalRecoveryEntry | undefined;
}

export function finalRecoveryDecisions(entries: readonly FinalRecoveryEntry[]): FinalRecoveryDecisions {
  const latest = (type: FinalRecoveryEntry['type']) => entries.filter((entry) => entry.type === type).at(-1);
  return { ruling: latest('JURY_RULING'), authorization: latest('REMEDY_AUTHORIZED'), completion: latest('COMPLETED') };
}

/** The 25m pistol Final profiles, whose recovery firing replaces or completes a five-shot series. */
export function is25mFinalProfile(profile: FinalRecoveryProcedureProfile): boolean {
  return profile === 'PISTOL_25M_RAPID_FIRE' || profile === 'PISTOL_25M_WOMEN';
}

/** The remedy a 25m Final recovery firing carries out: Rapid Fire repeats the series, P25 completes it. */
export function finalRecoveryFiringRemedy(
  profile: FinalRecoveryProcedureProfile,
): Extract<FinalRecoveryRemedy, 'REPEAT_SERIES' | 'COMPLETE_SERIES'> {
  return profile === 'PISTOL_25M_RAPID_FIRE' ? 'REPEAT_SERIES' : 'COMPLETE_SERIES';
}

/** A P25 Final EST failure, which ISSF 6.17.1.8(b) remedies with exactly one replacement shot. */
export function isP25FinalEstReplacement(value: {
  readonly incidentType?: FinalRecoveryCase['incidentType'];
  readonly procedureProfile: FinalRecoveryProcedureProfile;
}): boolean {
  return value.incidentType === 'EST_FAILURE' && value.procedureProfile === 'PISTOL_25M_WOMEN';
}
