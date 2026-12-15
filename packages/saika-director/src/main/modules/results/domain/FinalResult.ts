import { FinalResultId } from './FinalResultId';
import { EventId, ParticipantId } from '@/main/modules/championship';

export type FinalResultStatus = 'in_progress' | 'eliminated' | 'finished';

/**
 * Final-round result entity, filed once from the Lane score snapshots and the Final placing ledger.
 * Stage 1 holds the shots before the first elimination; stage 2 holds the rest.
 */
export class FinalResult {
  private constructor(
    public readonly id: FinalResultId,
    public readonly eventId: EventId,
    public readonly participantId: ParticipantId,
    public readonly playerName: string,
    public readonly affiliation: string,
    public readonly firingPointNumber: number,
    public readonly stage1Shots: readonly number[],
    public readonly stage1Total: number,
    public readonly stage2Shots: readonly number[],
    public readonly stage2Total: number,
    public readonly totalScore: number,
    public readonly finalRank: number,
    public readonly eliminatedAtShot: number | undefined,
    public readonly shootoffId: string | undefined,
    public readonly remarks: string,
    public readonly status: FinalResultStatus,
  ) {}

  /**
   * Restores a persisted result.
   */
  static reconstruct(
    id: FinalResultId,
    eventId: EventId,
    participantId: ParticipantId,
    playerName: string,
    affiliation: string,
    firingPointNumber: number,
    stage1Shots: number[],
    stage1Total: number,
    stage2Shots: number[],
    stage2Total: number,
    totalScore: number,
    finalRank: number,
    eliminatedAtShot: number | undefined,
    shootoffId: string | undefined,
    remarks: string,
    status: FinalResultStatus,
  ): FinalResult {
    return new FinalResult(
      id,
      eventId,
      participantId,
      playerName,
      affiliation,
      firingPointNumber,
      Object.freeze([...stage1Shots]),
      stage1Total,
      Object.freeze([...stage2Shots]),
      stage2Total,
      totalScore,
      finalRank,
      eliminatedAtShot,
      shootoffId,
      remarks,
      status,
    );
  }
}
