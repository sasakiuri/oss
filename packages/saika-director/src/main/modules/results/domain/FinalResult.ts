import type { FinalResultId } from './FinalResultId';
import type { EventId, ParticipantId } from '@/main/modules/championship';
import { frozenRecord } from '@/main/domain/frozenRecord';

export type FinalResultStatus = 'in_progress' | 'eliminated' | 'finished';

export interface FinalResultFields {
  readonly id: FinalResultId;
  readonly eventId: EventId;
  readonly participantId: ParticipantId;
  readonly playerName: string;
  readonly affiliation: string;
  readonly firingPointNumber: number;
  readonly stage1Shots: readonly number[];
  readonly stage1Total: number;
  readonly stage2Shots: readonly number[];
  readonly stage2Total: number;
  readonly totalScore: number;
  readonly finalRank: number;
  readonly eliminatedAtShot?: number | undefined;
  readonly shootoffId?: string | undefined;
  readonly remarks: string;
  readonly status: FinalResultStatus;
}

/**
 * Final-round result entity, filed once from the Lane score snapshots and the Final placing ledger.
 * Stage 1 holds the shots before the first elimination; stage 2 holds the rest.
 */
export class FinalResult extends frozenRecord<FinalResultFields>() {
  private constructor(fields: FinalResultFields) {
    // The stored Final correction bases hash these fields in this order (`finalCorrectionBasis`).
    super({
      id: fields.id,
      eventId: fields.eventId,
      participantId: fields.participantId,
      playerName: fields.playerName,
      affiliation: fields.affiliation,
      firingPointNumber: fields.firingPointNumber,
      stage1Shots: Object.freeze([...fields.stage1Shots]),
      stage1Total: fields.stage1Total,
      stage2Shots: Object.freeze([...fields.stage2Shots]),
      stage2Total: fields.stage2Total,
      totalScore: fields.totalScore,
      finalRank: fields.finalRank,
      eliminatedAtShot: fields.eliminatedAtShot,
      shootoffId: fields.shootoffId,
      remarks: fields.remarks,
      status: fields.status,
    });
  }

  /** Builds a filed or stored result from its fields. */
  static reconstruct(fields: FinalResultFields): FinalResult {
    return new FinalResult(fields);
  }
}
