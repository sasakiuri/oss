// SPDX-License-Identifier: Apache-2.0
import type {
  FinalTimedTargetRecoveryCapability,
  QualificationTimedTargetRecoveryCapability,
  QualificationTimedTargetSeriesRecoveryRule,
  RulePack,
  RuleStage,
  TimedTargetRecoveryCapability,
} from '../RulePackDefinition';

import { validatePositiveInteger, validateText } from './primitives';

export function validateTimedTargetRecovery(
  round: RulePack['round'],
  stages: readonly RuleStage[],
  recovery: TimedTargetRecoveryCapability,
): void {
  if (recovery.procedure === 'QUALIFICATION') {
    if (round !== 'QUALIFICATION') {
      throw new Error('Qualification timed-target recovery requires a Qualification Rule Pack');
    }
    const stageIds = validateInterruption(stages, recovery.interruption);
    if (recovery.missingShotComplaints) validateComplaints(stageIds, recovery.missingShotComplaints);
    if (recovery.targetFailure) validateTargetFailure(stageIds, recovery.targetFailure);
  } else {
    if (round !== 'FINAL') throw new Error('Final timed-target recovery requires a Final Rule Pack');
    validateFinalRecovery(recovery);
  }
  if (recovery.ruleReferences.length === 0) throw new Error('timedTarget.recovery.ruleReferences must not be empty');
  recovery.ruleReferences.forEach((reference) => validateText(reference, 'timedTarget.recovery.ruleReferences'));
}

function validateCompletion(rule: QualificationTimedTargetSeriesRecoveryRule, field: string): void {
  if (rule.treatment === 'COMPLETE_REMAINING_SHOTS' && rule.completion.mode === 'SECONDS_PER_SHOT') {
    validatePositiveInteger(rule.completion.secondsPerShot, field);
  }
}

/** Course validation already guarantees unique stage IDs. Keep course order when reporting the first missing rule. */
function validateInterruption(
  stages: readonly RuleStage[],
  interruption: QualificationTimedTargetRecoveryCapability['interruption'],
): ReadonlySet<string> {
  validatePositiveInteger(
    interruption.extraSightingWhenLongerThanSeconds,
    'timedTarget.recovery.interruption.extraSightingWhenLongerThanSeconds',
  );
  validatePositiveInteger(
    interruption.extraSightingSeriesShots,
    'timedTarget.recovery.interruption.extraSightingSeriesShots',
  );
  validateText(interruption.extraSightingRuleReference, 'timedTarget.recovery.interruption.extraSightingRuleReference');
  if (interruption.stages.length === 0) throw new Error('Qualification timed-target recovery requires a stage rule');

  const timedStages = new Set(
    stages
      .filter((stage) => stage.phase === 'MATCH' && stage.series.some((series) => series.timedTargetProgramId))
      .map((stage) => stage.id),
  );
  const seen = new Set<string>();
  for (const rule of interruption.stages) {
    validateText(rule.stageId, 'timedTarget.recovery.interruption.stageId');
    validateText(rule.ruleReference, `Timed-target recovery stage ${rule.stageId} ruleReference`);
    if (seen.has(rule.stageId)) throw new Error('Qualification timed-target recovery stage IDs must be unique');
    seen.add(rule.stageId);
    if (!timedStages.has(rule.stageId)) {
      throw new Error(`Timed-target recovery stage ${rule.stageId} must reference a timed MATCH stage`);
    }
    validateCompletion(rule.seriesRecovery, `Timed-target recovery stage ${rule.stageId} secondsPerShot`);
  }
  for (const stageId of timedStages) {
    if (!seen.has(stageId)) throw new Error(`Timed MATCH stage ${stageId} requires a Qualification recovery rule`);
  }
  return timedStages;
}

function validateComplaints(
  stages: ReadonlySet<string>,
  complaints: NonNullable<QualificationTimedTargetRecoveryCapability['missingShotComplaints']>,
): void {
  const seen = new Set<string>();
  for (const procedure of complaints) {
    if (seen.has(procedure.stageId) || !stages.has(procedure.stageId)) {
      throw new Error('Missing-shot complaint procedures require unique timed MATCH stage IDs');
    }
    seen.add(procedure.stageId);
    if (
      !['BEFORE_NEXT_SHOT', 'AFTER_SERIES'].includes(procedure.notification) ||
      procedure.seriesRepeatAllowed !== false
    ) {
      throw new Error('Invalid missing-shot notification or repeat policy');
    }
    validateText(procedure.ruleReference, 'missingShotComplaints.ruleReference');
  }
}

function validateTargetFailure(
  stages: ReadonlySet<string>,
  failure: NonNullable<QualificationTimedTargetRecoveryCapability['targetFailure']>,
): void {
  validatePositiveInteger(failure.extraSightingSeriesShots, 'targetFailure.extraSightingSeriesShots');
  validatePositiveInteger(failure.minimumPauseAfterSightingSeconds, 'targetFailure.minimumPauseAfterSightingSeconds');
  if (failure.ruleReferences.length === 0) throw new Error('Target failure rule references are required');
  failure.ruleReferences.forEach((reference) => validateText(reference, 'targetFailure.ruleReference'));
  const ids = failure.stages.map((stage) => stage.stageId);
  if (new Set(ids).size !== ids.length || ids.length !== stages.size || ids.some((id) => !stages.has(id))) {
    throw new Error('Target failure stages must match the timed MATCH stages');
  }
  for (const stage of failure.stages) {
    validateText(stage.ruleReference, 'targetFailure.stage.ruleReference');
    validateCompletion(stage.seriesRecovery, 'targetFailure.secondsPerShot');
  }
}

function validateFinalRecovery(recovery: FinalTimedTargetRecoveryCapability): void {
  validatePositiveInteger(recovery.remedyReadySeconds, 'timedTarget.recovery.remedyReadySeconds');
  if (recovery.nonAllowableMalfunctionPenaltyHits !== undefined) {
    validatePositiveInteger(
      recovery.nonAllowableMalfunctionPenaltyHits,
      'timedTarget.recovery.nonAllowableMalfunctionPenaltyHits',
    );
  }
  if (recovery.procedure === 'FINAL') {
    validatePositiveInteger(recovery.malfunctionClaims.maximum, 'timedTarget.recovery.malfunctionClaims.maximum');
  }
}
