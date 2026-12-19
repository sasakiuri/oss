import type { QualificationResultProjection } from '@/main/modules/results';
export type TeamResultVerificationKind = 'TEAM' | 'MIXED_TEAM';

export interface TeamResultVerificationReadinessRequest {
  eventId: string;
  resultKind: TeamResultVerificationKind;
  configuredChecks: number;
  requireResults: boolean;
  competingResultIds?: readonly string[];
}

export interface TeamResultVerificationReadiness {
  supported: boolean;
  configuredChecks: number;
  requiredChecks: number;
  checkedResults: number;
  snapshotRevision: string | null;
  currentVerificationId: string | null;
  issues: string[];
}

/** Reports team comparison coverage and outstanding verification issues. */
export interface ITeamResultVerificationReadiness {
  assess(
    request: TeamResultVerificationReadinessRequest,
    qualification: readonly QualificationResultProjection[],
  ): TeamResultVerificationReadiness;
}
