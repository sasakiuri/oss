import type { LaneCommandRecordStatus } from '@/shared/laneCommandOutcome';
import type { FinalControlDecisionDto } from '@/shared/ipc/contracts';

export type FinalControlEntryInput = {
  id: string;
  decisionId: string;
  statement: string;
  officialName: string;
  recordedAt: string;
} & (
  | { entryType: 'COMMAND_RESULT'; commandId: string; commandStatus: LaneCommandRecordStatus }
  | { entryType: 'VOID'; commandId: null; commandStatus: null }
);

export interface IFinalControlRepository {
  appendDecision(decision: Omit<FinalControlDecisionDto, 'voided' | 'commandCompleted' | 'commandAttempts'>): void;
  appendEntry(input: FinalControlEntryInput): void;
  findByCompetition(competitionId: string): FinalControlDecisionDto[];
  findById(id: string): FinalControlDecisionDto | null;
}
