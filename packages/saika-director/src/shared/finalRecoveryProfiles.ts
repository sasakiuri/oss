// SPDX-License-Identifier: Apache-2.0
import type { FinalRecoveryIncidentTypeDto, FinalRecoveryProcedureProfileDto } from './ipc/contracts';

/** The 25m pistol Final profiles, whose recovery firing replaces or completes a five-shot series. */
export function is25mFinalProfile(profile: FinalRecoveryProcedureProfileDto): boolean {
  return profile === 'PISTOL_25M_RAPID_FIRE' || profile === 'PISTOL_25M_WOMEN';
}

/** A 25m Final malfunction is recorded for exactly one finalist and Lane. */
export function requiresSingleRecoveryLane(
  profile: FinalRecoveryProcedureProfileDto,
  incidentType: FinalRecoveryIncidentTypeDto,
): boolean {
  return incidentType === 'MALFUNCTION' && is25mFinalProfile(profile);
}

/** A Mixed Team Final counts the malfunction allowance per team, every other Final per athlete. */
export function allowanceSubjectKind(profile: FinalRecoveryProcedureProfileDto): 'TEAM' | 'ATHLETE' {
  return profile === 'RIFLE_PISTOL_10M_50M_MIXED_TEAM' ? 'TEAM' : 'ATHLETE';
}
