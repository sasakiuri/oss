import type { Result } from './Result';
import type { LaneScorePayload } from '@sasakiuri/saika-protocol/LaneScore';

export interface SubmittedResultSession {
  id: string;
  held?: true;
  assignment: LaneScorePayload['sourceAssignment'];
}

export interface IResultRepository {
  recordSourceHold(eventId: string, competitionId: string, participantId: string, subjectId: string): void;
  /** Runs a filing as one immediate transaction. */
  transaction<T>(file: () => T): T;
  save(result: Result): void;
  replaceByCompetitionId(
    eventId: string,
    relayNumber: number,
    competitionId: string,
    results: Result[],
    submittedSessions?: ReadonlyMap<string, SubmittedResultSession>,
  ): void;
  findById(id: string): Result | null;
  findByEventId(eventId: string): Result[];
  findByEventIdAndRelay(eventId: string, relayNumber: number): Result[];
  findByCompetitionId(eventId: string, relayNumber: number, competitionId: string): Result[];
  findByParticipantId(participantId: string): Result | null;
  deleteById(id: string): void;
  deleteByEventId(eventId: string): void;
  updateStatus(resultIds: string[], status: 'published' | 'confirmed'): void;
}
