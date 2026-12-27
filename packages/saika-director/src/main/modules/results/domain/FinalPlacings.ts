import { eliminationCheckpoints } from '@/main/domain/roundConfig';
import type { CompetitionTypeDefinition } from '@/shared/competitionTypes';

/** A completed checkpoint of a Final placing ledger: the rank it decided and where in the course it was decided. */
export interface FinalPlacingDecision {
  readonly rank: number;
  readonly afterShot: number;
  readonly competitionId: string;
  readonly eventId: string | null;
  readonly competitionTypeId: string;
}

export interface FinalPlacingRules<Decision extends FinalPlacingDecision> {
  readonly definition: CompetitionTypeDefinition;
  /** How refusals name the Final, such as `Final` or `Mixed Team Final`. */
  readonly label: string;
  /** How refusals name the placed subjects, such as `eliminated Lane`. */
  readonly placedSubjects: string;
  readonly subjectOf: (decision: Decision) => string;
}

/**
 * The completed checkpoints that placed ranks `field` down to 2 of the event, by the subject each placed, or the
 * refusal of the first rule the ledger breaks. Rank 1 is the one subject no checkpoint placed.
 */
export function finalPlacings<Decision extends FinalPlacingDecision>(
  decisions: readonly Decision[],
  field: number,
  source: { readonly competitionId: string; readonly competitionTypeId: string; readonly eventId: string },
  rules: FinalPlacingRules<Decision>,
): Map<string, Decision> | string {
  const checkpoints = eliminationCheckpoints(rules.definition, field);
  const byRank = new Map(decisions.map((decision) => [decision.rank, decision]));
  for (let rank = field; rank >= 2; rank -= 1) {
    const decision = byRank.get(rank);
    if (!decision) return `${rules.label} rank ${rank} has no completed checkpoint command`;
    if (decision.competitionId !== source.competitionId) {
      return `${rules.label} rank ${rank} checkpoint belongs to another competition`;
    }
    if (decision.eventId !== null && decision.eventId !== source.eventId) {
      return `${rules.label} rank ${rank} checkpoint is linked to another event`;
    }
    if (decision.competitionTypeId !== source.competitionTypeId) {
      return `${rules.label} rank ${rank} checkpoint uses another competition type`;
    }
    const checkpoint = checkpoints?.find((item) => item.rank === rank);
    if (!checkpoint || checkpoint.afterShot !== decision.afterShot) {
      return `${rules.label} rank ${rank} checkpoint does not match the course of fire`;
    }
  }
  // Both maps collapse duplicate decisions for the same rank and subject. Count the original entries.
  if (decisions.length !== field - 1) {
    return `${rules.label} checkpoint history contains duplicate or unexpected ranks`;
  }
  const bySubject = new Map(decisions.map((decision) => [rules.subjectOf(decision), decision]));
  if (bySubject.size !== field - 1) {
    return `${rules.label} checkpoint history does not identify each ${rules.placedSubjects} exactly once`;
  }
  return bySubject;
}

/** The refusal when the placings do not leave exactly one subject as the winner. */
export function finalWinnerRefusal(label: string, unplaced: number): string | null {
  return unplaced === 1 ? null : `${label} history must leave one winner; found ${unplaced}`;
}
