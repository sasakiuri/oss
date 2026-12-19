import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, sha256Digest } from '@/main/domain/guards';

export type FinalPlacementReviewEntryType = 'REVIEW' | 'REVOCATION';

export interface FinalPlacementAssignment {
  readonly resultId: string;
  readonly participantId: string;
  readonly rank: number;
}

export interface CreateFinalPlacementReviewProps {
  eventId: string;
  scoringRevision: string;
  placements: readonly FinalPlacementAssignment[];
  ruleReference: string;
  statement: string;
  officialName: string;
  recordedAt?: Date;
  placingReturnId?: string;
}

interface FinalPlacementReviewEntryFields {
  readonly id: string;
  readonly eventId: string;
  readonly type: FinalPlacementReviewEntryType;
  readonly scoringRevision: string;
  readonly placements: readonly FinalPlacementAssignment[];
  readonly ruleReference: string;
  readonly statement: string;
  readonly officialName: string;
  readonly recordedAt: Date;
  readonly reversesReviewId: string | null;
  readonly placingReturnId: string | null;
}

/** Immutable Final placement review or a linked revocation in an append-only event stream. */
export class FinalPlacementReviewEntry extends frozenRecord<FinalPlacementReviewEntryFields>() {
  private constructor(fields: FinalPlacementReviewEntryFields) {
    super({
      ...fields,
      placements: Object.freeze(fields.placements.map((placement) => Object.freeze({ ...placement }))),
    });
  }

  static createReview(props: CreateFinalPlacementReviewProps): FinalPlacementReviewEntry {
    validateReview(props);
    return new FinalPlacementReviewEntry({
      id: crypto.randomUUID(),
      eventId: props.eventId.trim(),
      type: 'REVIEW',
      scoringRevision: props.scoringRevision,
      placements: props.placements,
      ruleReference: props.ruleReference.trim(),
      statement: props.statement.trim(),
      officialName: props.officialName.trim(),
      recordedAt: validDate(props.recordedAt),
      reversesReviewId: null,
      placingReturnId: props.placingReturnId ?? null,
    });
  }

  static createRevocation(
    review: FinalPlacementReviewEntry,
    props: { ruleReference: string; reason: string; officialName: string; recordedAt?: Date },
  ): FinalPlacementReviewEntry {
    if (review.type !== 'REVIEW') throw new Error('Only a Final placement review can be revoked');
    requiredText(props.ruleReference, 'ruleReference');
    requiredText(props.reason, 'reason');
    requiredText(props.officialName, 'officialName');
    return new FinalPlacementReviewEntry({
      id: crypto.randomUUID(),
      eventId: review.eventId,
      type: 'REVOCATION',
      scoringRevision: review.scoringRevision,
      placements: review.placements,
      ruleReference: props.ruleReference.trim(),
      statement: props.reason.trim(),
      officialName: props.officialName.trim(),
      recordedAt: validDate(props.recordedAt),
      reversesReviewId: review.id,
      placingReturnId: review.placingReturnId,
    });
  }

  static reconstruct(props: FinalPlacementReviewEntryFields): FinalPlacementReviewEntry {
    return new FinalPlacementReviewEntry({
      id: props.id,
      eventId: props.eventId,
      type: props.type,
      scoringRevision: props.scoringRevision,
      placements: props.placements,
      ruleReference: props.ruleReference,
      statement: props.statement,
      officialName: props.officialName,
      recordedAt: new Date(props.recordedAt.getTime()),
      reversesReviewId: props.reversesReviewId,
      placingReturnId: props.placingReturnId,
    });
  }
}

/** The latest review is authoritative unless a later entry explicitly revokes it. */
/** A Final result that a placement review must place, unless it carries a classification code. */
export interface FinalPlacementTarget {
  readonly id: string;
  readonly participantId: string;
  readonly playerName: string;
  readonly classificationCode: string | null;
}

/**
 * Returns why the placements do not give every non-classified Final result exactly one unique positive rank,
 * or null when they do.
 */
export function findPlacementViolation(
  placements: readonly FinalPlacementAssignment[],
  results: readonly FinalPlacementTarget[],
): string | null {
  const rankedResults = results.filter((result) => result.classificationCode === null);
  if (placements.length !== rankedResults.length) {
    return 'Every non-classified Final result must have exactly one placement';
  }
  const placementByParticipant = new Map(placements.map((placement) => [placement.participantId, placement]));
  if (placementByParticipant.size !== placements.length) {
    return 'Every non-classified Final participant must have exactly one placement';
  }
  const ranks = new Set<number>();
  for (const result of rankedResults) {
    const placement = placementByParticipant.get(result.participantId);
    if (!placement || placement.resultId !== result.id) {
      return `Placement target for ${result.playerName} does not match the current Final result`;
    }
    if (!Number.isInteger(placement.rank) || placement.rank < 1 || ranks.has(placement.rank)) {
      return 'Final placements must use unique positive ranks';
    }
    ranks.add(placement.rank);
  }
  return null;
}

export function getCurrentFinalPlacementReview(
  entries: readonly FinalPlacementReviewEntry[],
): FinalPlacementReviewEntry | null {
  let current: FinalPlacementReviewEntry | null = null;
  for (const entry of entries) {
    if (entry.type === 'REVIEW') current = entry;
    if (entry.type === 'REVOCATION' && current?.id === entry.reversesReviewId) current = null;
  }
  return current;
}

function validateReview(props: CreateFinalPlacementReviewProps): void {
  requiredText(props.eventId, 'eventId');
  sha256Digest(props.scoringRevision, 'scoringRevision');
  requiredText(props.ruleReference, 'ruleReference');
  requiredText(props.statement, 'statement');
  requiredText(props.officialName, 'officialName');
  const resultIds = new Set<string>();
  const participantIds = new Set<string>();
  const ranks = new Set<number>();
  for (const placement of props.placements) {
    requiredText(placement.resultId, 'placement.resultId');
    requiredText(placement.participantId, 'placement.participantId');
    if (!Number.isInteger(placement.rank) || placement.rank < 1) {
      throw new Error('Placement ranks must be positive integers');
    }
    if (resultIds.has(placement.resultId) || participantIds.has(placement.participantId)) {
      throw new Error('Every result and participant must have exactly one placement');
    }
    if (ranks.has(placement.rank)) throw new Error('Final placement ranks must be unique');
    resultIds.add(placement.resultId);
    participantIds.add(placement.participantId);
    ranks.add(placement.rank);
  }
  validDate(props.recordedAt);
}

function validDate(value: Date | undefined): Date {
  const date = value ?? new Date();
  if (!Number.isFinite(date.getTime())) throw new Error('recordedAt must be valid');
  return new Date(date.getTime());
}
