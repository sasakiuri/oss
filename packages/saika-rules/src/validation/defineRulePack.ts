import { validateEstComplaintCapability } from '../EstComplaintPolicy';
import { validateQualificationMalfunctionCapability } from '../QualificationMalfunction';
import type { RulePack } from '../RulePackDefinition';

import { validateFinalSeriesAdjudication, validateFiringWindowReview } from './adjudication';
import { validateCommands } from './commands';
import { validateCourseOfFire } from './courseOfFire';
import { validateIsoDate, validateNonNegativeInteger, validatePositiveInteger, validateText } from './primitives';
import { validateFinalRankingCheckpoints, validateShotResultProjection } from './ranking';
import { validateScoring } from './scoring';
import { validateTimedTargetCapability } from './timedTarget';

export function defineRulePack(pack: RulePack): RulePack {
  if (pack.schemaVersion !== 1) throw new Error('Rule Pack schemaVersion must be 1');
  if (pack.round !== 'ELIMINATION' && pack.round !== 'QUALIFICATION' && pack.round !== 'FINAL') {
    throw new Error('Rule Pack round must be ELIMINATION, QUALIFICATION or FINAL');
  }
  if (pack.capabilities.estComplaints) validateEstComplaintCapability(pack.capabilities.estComplaints);
  validateText(pack.id, 'id');
  validateText(pack.eventCode, 'eventCode');
  validateText(pack.displayName, 'displayName');
  validateText(pack.discipline, 'discipline');
  validateText(pack.authority.organization, 'authority.organization');
  validateText(pack.authority.edition, 'authority.edition');
  validateText(pack.capabilities.target.scoringProfileId, 'target.scoringProfileId');
  if (pack.capabilities.target.scoringGaugeProfileId !== undefined) {
    validateText(pack.capabilities.target.scoringGaugeProfileId, 'target.scoringGaugeProfileId');
  }
  validateIsoDate(pack.authority.effectiveFrom, 'authority.effectiveFrom');
  if (pack.authority.effectiveUntil !== undefined) {
    validateIsoDate(pack.authority.effectiveUntil, 'authority.effectiveUntil');
    if (pack.authority.effectiveUntil < pack.authority.effectiveFrom) {
      throw new Error('authority.effectiveUntil must not precede authority.effectiveFrom');
    }
  }

  validateCourseOfFire(pack);
  validateFinalRankingCheckpoints(pack);
  validateShotResultProjection(pack);
  const { verification, publication } = pack.capabilities;
  if (verification !== undefined) {
    validateNonNegativeInteger(verification?.topIndividualResults, 'verification.topIndividualResults');
    validateNonNegativeInteger(verification?.topTeamResultsWhenPublished, 'verification.topTeamResultsWhenPublished');
  }
  if (publication !== undefined) {
    if (typeof publication?.preliminaryRequired !== 'boolean') {
      throw new Error('publication.preliminaryRequired must be a boolean');
    }
    validatePositiveInteger(publication.scoreProtestWindowSeconds, 'publication.scoreProtestWindowSeconds');
    // Publication records use four-digit UTC years. The window must work at least on the effective date.
    const windowMs = publication.scoreProtestWindowSeconds * 1000;
    if (Date.parse(pack.authority.effectiveFrom) + windowMs > Date.parse('9999-12-31T23:59:59.999Z')) {
      throw new Error('publication.scoreProtestWindowSeconds cannot produce a valid deadline');
    }
  }
  const eliminationPlanning = pack.capabilities.outdoorEliminationPlanning;
  if (eliminationPlanning) {
    if (pack.round !== 'ELIMINATION') {
      throw new Error('outdoorEliminationPlanning is valid only for an ELIMINATION Rule Pack');
    }
    if (eliminationPlanning.minimumQualificationAthletes !== undefined) {
      validatePositiveInteger(
        eliminationPlanning.minimumQualificationAthletes,
        'outdoorEliminationPlanning.minimumQualificationAthletes',
      );
    }
    validatePositiveInteger(
      eliminationPlanning.preferredDaysBeforeQualification,
      'outdoorEliminationPlanning.preferredDaysBeforeQualification',
    );
  }
  validateCommands(pack);
  validateFiringWindowReview(pack);
  validateFinalSeriesAdjudication(pack);
  validateTimedTargetCapability(pack);
  if (pack.capabilities.qualificationMalfunction) {
    validateQualificationMalfunctionCapability(pack.capabilities.qualificationMalfunction, {
      round: pack.round,
      stages: pack.capabilities.courseOfFire.stages,
    });
  }
  validateScoring(pack);
  return deepFreeze(pack);
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== 'object' || value === null || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}
