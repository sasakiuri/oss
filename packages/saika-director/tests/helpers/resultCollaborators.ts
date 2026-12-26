// SPDX-License-Identifier: Apache-2.0
import type {
  IQualificationScoreOverlaySource,
  IResultClassificationOverlaySource,
  IResultScoreCorrectionSource,
} from '@/main/modules/results';
import type {
  ITeamResultVerificationReadiness,
  TeamResultVerificationReadiness,
  TeamResultVerificationReadinessRequest,
} from '@/main/modules/result-verification/application/ITeamResultVerificationReadiness';
import type { IScoringDecisionAdmissionPolicy } from '@/main/modules/scoring-decisions';
import type { IParticipantEligibilityReader } from '@/main/shared-infra/operations/ParticipantEligibility';

// Stand-ins for the collaborators composition always supplies, for tests of one module without the others.

/** No event- or championship-wide classification. */
export const noResultClassificationOverlays: IResultClassificationOverlaySource = Object.freeze({
  findByEventId: () => [],
});

/** No replacement series. */
export const noQualificationScoreOverlays: IQualificationScoreOverlaySource = Object.freeze({
  forResult: () => ({ revision: '', active: [] }),
});

/** No Jury score correction. */
export const noResultScoreCorrections: IResultScoreCorrectionSource = Object.freeze({
  project: (basis: Parameters<IResultScoreCorrectionSource['project']>[0]) => ({
    shots: basis.shots,
    shotOrigins: basis.shots.map((_, sourceShotIndex) => ({ sourceShotIndex, corrected: false })),
    revision: '',
    ids: [],
    remarks: [],
    issues: [],
  }),
});

/** Every scoring decision is admitted. */
export const allowAllScoringDecisions: IScoringDecisionAdmissionPolicy = Object.freeze({
  assertAllowed: () => undefined,
});

/** Every participant is eligible. */
export const allowAllParticipantEligibility: IParticipantEligibilityReader = Object.freeze({
  blockedForEvent: () => new Map(),
  assess: (participantId: string) => ({
    participantId,
    eligible: true,
    blockingCode: null,
    decisionIds: [],
    reason: null,
  }),
});

/** No team verification: unchecked teams pass only when no team checks are configured. */
export class UnsupportedTeamResultVerificationReadiness implements ITeamResultVerificationReadiness {
  assess(request: TeamResultVerificationReadinessRequest): TeamResultVerificationReadiness {
    const supported = request.configuredChecks === 0 && !request.requireResults;
    return {
      supported,
      configuredChecks: request.configuredChecks,
      requiredChecks: request.configuredChecks,
      checkedResults: 0,
      snapshotRevision: null,
      currentVerificationId: null,
      issues: supported
        ? []
        : [
            request.configuredChecks > 0
              ? `Verification of the top ${request.configuredChecks} team results is not implemented`
              : 'Mixed Team entry verification is unavailable',
          ],
    };
  }
}

export const allPublicationReviews = Object.freeze({
  requireObservationReviews: true,
  requireIncidentReports: true,
  requireFinalRecoveriesComplete: true,
  requireProtestCasesComplete: true,
  requireEquipmentChecksComplete: true,
});
