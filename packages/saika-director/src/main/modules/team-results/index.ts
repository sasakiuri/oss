export { teamResultsModule } from './teamResults.module';
export { TeamResultsService } from './application/TeamResultsService';
export type { IFiledTeamEntrySource, ITeamTieBreakPolicyResolver } from './application/TeamResultPorts';
export * from './domain/TeamResultPolicy';
export type {
  IMixedTeamFinalResultRepository,
  MixedTeamFinalMemberResult,
  MixedTeamFinalResultRecord,
} from './domain/IMixedTeamFinalResultRepository';
export { teamEntryDetailsDiffer } from './application/teamResultRosters';
