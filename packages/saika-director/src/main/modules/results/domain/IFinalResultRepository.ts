import type { FinalResult } from './FinalResult';

export interface IFinalResultRepository {
  save(result: FinalResult, sourceCompetitionId?: string): void;
  findById(id: string): FinalResult | undefined;
  findByEventId(eventId: string): FinalResult[];
  deleteByEventId(eventId: string): void;
  transaction<T>(work: () => T): T;
}
