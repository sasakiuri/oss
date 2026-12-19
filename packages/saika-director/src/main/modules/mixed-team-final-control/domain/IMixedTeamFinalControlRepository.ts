import type { MixedTeamFinalDecisionDto } from '@/shared/ipc/contracts';

export type MixedTeamFinalEntryInput = {
  id: string;
  decisionId: string;
  statement: string;
  officialName: string;
  recordedAt: string;
} & (
  | { entryType: 'COMMAND_BATCH'; commandResults: MixedTeamFinalDecisionDto['commandAttempts'][number]['laneResults'] }
  | { entryType: 'VOID'; commandResults: null }
);

export interface IMixedTeamFinalControlRepository {
  appendDecision(
    decision: Omit<MixedTeamFinalDecisionDto, 'voided' | 'commandCompleted' | 'latestLaneStatuses' | 'commandAttempts'>,
  ): void;
  appendEntry(input: MixedTeamFinalEntryInput): void;
  findByCompetition(competitionId: string): MixedTeamFinalDecisionDto[];
  findById(id: string): MixedTeamFinalDecisionDto | null;
}
