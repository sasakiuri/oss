import type { FinalSeriesIncidentKind, FiringWindowReviewKind, RulePack } from '../RulePackDefinition';

import { validatePositiveInteger, validateText } from './primitives';

const reviewKinds = new Set<FiringWindowReviewKind>([
  'BEFORE_PREPARATION_AND_SIGHTING_START',
  'BETWEEN_PREPARATION_AND_SIGHTING_STOP_AND_MATCH_START',
  'AFTER_MATCH_STOP',
]);

const incidentKinds = new Set<FinalSeriesIncidentKind>([
  'LATE_OR_UNFIRED_SHOT',
  'MULTIPLE_SHOTS_SAME_TARGET',
  'READY_POSITION',
]);

function requireList(items: readonly unknown[], field: string): void {
  if (!Array.isArray(items)) throw new Error(`${field} must be an array`);
  if (items.length === 0) throw new Error(`${field} must not be empty`);
}

export function validateFiringWindowReview(pack: RulePack): void {
  const firingWindowReview = pack.capabilities.firingWindowReview;
  if (firingWindowReview === undefined) return;
  requireList(firingWindowReview?.rules, 'firingWindowReview.rules');
  const ruleIds = new Set<string>();
  for (const rule of firingWindowReview.rules) {
    if (!reviewKinds.has(rule?.kind)) {
      throw new Error('firingWindowReview.rules.kind must be a supported review category');
    }
    validateText(rule.id, 'firingWindowReview.rules.id');
    validateText(rule.ruleReference, `firingWindowReview rule ${rule.id} ruleReference`);
    validateText(rule.reviewGuidance, `firingWindowReview rule ${rule.id} reviewGuidance`);
    if (ruleIds.has(rule.id)) throw new Error('firingWindowReview.rules must have unique IDs');
    ruleIds.add(rule.id);
  }
}

export function validateFinalSeriesAdjudication(pack: RulePack): void {
  const capability = pack.capabilities.finalSeriesAdjudication;
  if (capability === undefined) return;
  if (pack.round !== 'FINAL') throw new Error('finalSeriesAdjudication is only valid for Finals');
  requireList(capability?.incidents, 'finalSeriesAdjudication.incidents');

  const kinds = new Set<FinalSeriesIncidentKind>();
  for (const incident of capability.incidents) {
    if (!incidentKinds.has(incident?.kind)) {
      throw new Error('finalSeriesAdjudication requires a supported incident kind');
    }
    if (kinds.has(incident.kind)) throw new Error('finalSeriesAdjudication incidents must have unique kinds');
    kinds.add(incident.kind);
    validateText(incident.label, `finalSeriesAdjudication ${incident.kind} label`);
    validateText(incident.ruleReference, `finalSeriesAdjudication ${incident.kind} ruleReference`);
    if (typeof incident.warningBeforePenalty !== 'boolean') {
      throw new Error(`finalSeriesAdjudication ${incident.kind} warningBeforePenalty must be a boolean`);
    }
    requireList(incident.reviewGuidance, `finalSeriesAdjudication ${incident.kind} reviewGuidance`);
    for (const item of incident.reviewGuidance) {
      validateText(item, `finalSeriesAdjudication ${incident.kind} reviewGuidance`);
    }
    if (incident.minimumConcurringJuryMembers !== undefined) {
      validatePositiveInteger(
        incident.minimumConcurringJuryMembers,
        `finalSeriesAdjudication ${incident.kind} minimumConcurringJuryMembers`,
      );
    }
    requireList(incident.consequences, `finalSeriesAdjudication ${incident.kind} consequences`);
    for (const consequence of incident.consequences) {
      const field = `finalSeriesAdjudication ${incident.kind} consequences`;
      if (consequence?.action === 'DEDUCT') {
        if (consequence.when !== 'EACH_OCCURRENCE' && consequence.when !== 'FIRST_VIOLATION') {
          throw new Error(`${field} has an unsupported deduction condition`);
        }
        if (consequence.unit !== 'HITS') throw new Error(`${field} deduction unit must be HITS`);
        if (consequence.sourceShotTreatment !== undefined && consequence.sourceShotTreatment !== 'MISS') {
          throw new Error(`${field} has an unsupported sourceShotTreatment`);
        }
        validatePositiveInteger(consequence.amount, `finalSeriesAdjudication ${incident.kind} deduction`);
        if (pack.capabilities.resultProjection?.displayUnit !== 'HITS') {
          throw new Error(
            `finalSeriesAdjudication ${incident.kind} HIT deduction requires a HIT_MISS result projection`,
          );
        }
      } else if (consequence?.action === 'DISQUALIFY') {
        if (consequence.when !== 'SECOND_OR_LATER' || consequence.classification !== 'DSQ') {
          throw new Error(`${field} has an invalid disqualification condition or classification`);
        }
      } else {
        throw new Error(`${field} has an unsupported action`);
      }
    }
  }
}
