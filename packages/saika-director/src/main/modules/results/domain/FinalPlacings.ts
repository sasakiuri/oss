/** A completed checkpoint of a Final placing ledger: the rank it decided, for which event and competition type. */
export interface FinalPlacingDecision {
  readonly rank: number;
  readonly eventId: string | null;
  readonly competitionTypeId: string;
}

export interface FinalPlacingRules<Decision extends FinalPlacingDecision> {
  /** How refusals name the Final, such as `Final` or `Mixed Team Final`. */
  readonly label: string;
  /** How refusals name the placed subjects, such as `eliminated Lane`. */
  readonly placedSubjects: string;
  readonly subjectOf: (decision: Decision) => string;
  /**
   * A Mixed Team Final also refuses a checkpoint of another competition type and a rank outside its field; the
   * individual Final does not check these.
   */
  readonly competitionTypeId?: string;
  readonly onlyFieldRanks?: boolean;
}

/**
 * The completed checkpoints that placed ranks `field` down to 2 of the event, by the subject each placed, or the
 * refusal of the first rule the ledger breaks. Rank 1 is the one subject no checkpoint placed.
 */
export function finalPlacings<Decision extends FinalPlacingDecision>(
  decisions: readonly Decision[],
  field: number,
  eventId: string,
  rules: FinalPlacingRules<Decision>,
): Map<string, Decision> | string {
  const byRank = new Map(decisions.map((decision) => [decision.rank, decision]));
  for (let rank = field; rank >= 2; rank -= 1) {
    const decision = byRank.get(rank);
    if (!decision) return `${rules.label} rank ${rank} has no completed checkpoint command`;
    if (decision.eventId && decision.eventId !== eventId) {
      return `${rules.label} rank ${rank} checkpoint is linked to another event`;
    }
    if (rules.competitionTypeId !== undefined && decision.competitionTypeId !== rules.competitionTypeId) {
      return `${rules.label} rank ${rank} checkpoint uses another competition type`;
    }
  }
  if (rules.onlyFieldRanks && byRank.size !== field - 1) {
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
