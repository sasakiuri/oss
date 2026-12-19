import type { ResultId } from './ResultId';
import type { EventId, ParticipantId } from '@/main/modules/championship';
import { frozenRecord } from '@/main/domain/frozenRecord';
import type { RankingShotEvidence, ResultFormat } from '@/shared/competitionTypes';

export type ResultStatus = 'published' | 'confirmed';

export interface ResultFields {
  readonly id: ResultId;
  readonly eventId: EventId;
  readonly participantId: ParticipantId;
  readonly playerName: string;
  readonly affiliation: string;
  readonly totalScore: number;
  readonly seriesScores: readonly number[];
  readonly shots: readonly number[];
  readonly relayNumber: number;
  readonly confirmedAt: Date;
  readonly status: ResultStatus;
  readonly sourceCompetitionId: string | null;
  readonly familyName: string;
  readonly sourceLaneId: string | null;
  /** A null slot preserves the position of unreadable filed evidence. */
  readonly rankingShots: readonly (RankingShotEvidence | null)[];
}

/** The fields a caller may leave out: the source, the family name (the player name) and the shot evidence. */
type ResultProps = Omit<ResultFields, 'sourceCompetitionId' | 'familyName' | 'sourceLaneId' | 'rankingShots'> &
  Partial<Pick<ResultFields, 'sourceCompetitionId' | 'familyName' | 'sourceLaneId' | 'rankingShots'>>;

/**
 * Qualification result entity. An optional ResultFormat configures series and shot counts;
 * the backward-compatible default is six series and 60 shots.
 * New persisted results retain the exact series and shot counts supplied by the format.
 */
export class Result extends frozenRecord<ResultFields>() {
  private constructor(fields: ResultFields) {
    super({
      ...fields,
      seriesScores: Object.freeze([...fields.seriesScores]),
      shots: Object.freeze([...fields.shots]),
      rankingShots: Object.freeze(
        fields.rankingShots.map((shot) => (shot === null ? null : Object.freeze({ ...shot }))),
      ),
    });
  }

  /** A result filed now, its series and shots padded to the format. */
  static create(
    props: Omit<ResultProps, 'confirmedAt' | 'status'> & { status?: ResultStatus; format?: ResultFormat },
  ): Result {
    const maxSeries = props.format?.totalSeries ?? 6;
    const maxShots = props.format?.totalShots ?? 60;

    if (props.seriesScores.length > maxSeries) {
      throw new Error(`seriesScores must have at most ${maxSeries} elements, got ${props.seriesScores.length}`);
    }
    if (props.shots.length > maxShots) {
      throw new Error(`shots must have at most ${maxShots} elements, got ${props.shots.length}`);
    }

    return new Result({
      id: props.id,
      eventId: props.eventId,
      participantId: props.participantId,
      playerName: props.playerName,
      affiliation: props.affiliation,
      totalScore: props.totalScore,
      seriesScores: padded(props.seriesScores, maxSeries),
      shots: padded(props.shots, maxShots),
      relayNumber: props.relayNumber,
      confirmedAt: new Date(),
      status: props.status ?? 'published',
      sourceCompetitionId: props.sourceCompetitionId ?? null,
      familyName: props.familyName?.trim() || props.playerName.trim(),
      sourceLaneId: props.sourceLaneId ?? null,
      rankingShots: props.rankingShots ?? [],
    });
  }

  /** A stored result, as it was filed. */
  static reconstruct(props: ResultProps): Result {
    return new Result({
      ...props,
      sourceCompetitionId: props.sourceCompetitionId ?? null,
      familyName: props.familyName || props.playerName,
      sourceLaneId: props.sourceLaneId ?? null,
      rankingShots: props.rankingShots ?? [],
    });
  }
}

function padded(scores: readonly number[], length: number): number[] {
  const values = [...scores];
  while (values.length < length) values.push(0);
  return values;
}
