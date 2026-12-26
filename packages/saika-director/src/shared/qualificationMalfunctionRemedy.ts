// SPDX-License-Identifier: Apache-2.0
import type { QualificationMalfunctionCaseDto } from './ipc/contracts';
import type { QUALIFICATION_MALFUNCTION_REMEDIES } from './ipc/contracts/qualificationMalfunctions.contract';

type Stage = QualificationMalfunctionCaseDto['policySnapshot']['stages'][number];
type Remedy = (typeof QUALIFICATION_MALFUNCTION_REMEDIES)[number];

/** The parts of a case its remedy depends on; main's case and the renderer's DTO both have them. */
export interface QualificationMalfunctionRemedyCase {
  readonly claimMode: QualificationMalfunctionCaseDto['claimMode'];
  readonly phase: QualificationMalfunctionCaseDto['phase'];
  readonly stageId: string | null;
  readonly seriesShotLimit: number | null;
  readonly recordedShots: number;
  readonly policySnapshot: { readonly stages: readonly Pick<Stage, 'stageId' | 'allowableTreatment'>[] };
}

/** The remedy the policy requires with the number of shots to fire, or what the case lacks to decide it. */
export type QualificationMalfunctionRemedyDecision =
  | { readonly remedy: Remedy; readonly shotsToFire: number }
  | { readonly missing: 'CLASSIFICATION' | 'STAGE_TREATMENT' | 'SERIES_SHOT_LIMIT' };

/**
 * The remedy for a case: none for a documentation-only record, a miss after a non-allowable ruling, otherwise the
 * sighting or stage treatment of an allowable ruling. Main refuses another remedy; the renderer offers this one.
 */
export function qualificationMalfunctionRemedy(
  value: QualificationMalfunctionRemedyCase,
  classification: 'ALLOWABLE' | 'NON_ALLOWABLE' | null,
): QualificationMalfunctionRemedyDecision {
  if (value.claimMode === 'DOCUMENTATION_ONLY') return { remedy: 'NO_FURTHER_ACTION', shotsToFire: 0 };
  if (!classification) return { missing: 'CLASSIFICATION' };
  if (classification === 'NON_ALLOWABLE') return { remedy: 'SCORE_UNFIRED_AS_MISS', shotsToFire: 0 };
  if (value.phase === 'SIGHTING') return { remedy: 'CONTINUE_WITHIN_ORIGINAL_TIME', shotsToFire: 0 };
  const treatment = value.policySnapshot.stages.find((stage) => stage.stageId === value.stageId)?.allowableTreatment;
  if (!treatment) return { missing: 'STAGE_TREATMENT' };
  switch (treatment.type) {
    case 'CONTINUE_WITHIN_ORIGINAL_TIME':
      return { remedy: treatment.type, shotsToFire: 0 };
    case 'REPEAT_FULL_SERIES':
      return { remedy: treatment.type, shotsToFire: treatment.shots };
    case 'COMPLETE_REMAINING_SHOTS':
      if (value.seriesShotLimit === null) return { missing: 'SERIES_SHOT_LIMIT' };
      return { remedy: treatment.type, shotsToFire: value.seriesShotLimit - value.recordedShots };
  }
}
