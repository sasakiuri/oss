import type { ShotObservationEvidencePayload } from '@sasakiuri/saika-protocol/Shots';

export interface ShotObservationEvidenceRecord {
  readonly evidence: ShotObservationEvidencePayload;
  readonly observedAt: Date;
  readonly payloadJson: string;
}

export interface PendingObservationInput {
  readonly competitionId: string;
  readonly laneId: string;
  readonly sessionId: string | null;
  readonly reason: 'UNKNOWN_FORMAT' | 'UNREADABLE_RECORD';
  readonly bytes: Buffer;
}

export interface PendingObservation extends Omit<PendingObservationInput, 'bytes'> {
  readonly id: string;
  readonly digest: string;
  readonly observedAt: string;
}

/** Independent append-only journal for accepted and unscored target observations. */
export interface IShotObservationEvidenceJournal {
  preservePending(input: PendingObservationInput): void;
  findPending(competitionId: string): PendingObservation[];
  append(record: ShotObservationEvidenceRecord): void;
  findByCompetition(competitionId: string): ShotObservationEvidenceRecord[];
}
