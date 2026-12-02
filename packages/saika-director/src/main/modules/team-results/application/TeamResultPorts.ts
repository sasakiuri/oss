import type { ParticipantGender } from '@/main/modules/championship';
import type { TeamTieBreakPolicy } from '../domain/TeamResultPolicy';

/** Resolves event-specific ranking rules without coupling team aggregation to event persistence. */
export interface ITeamTieBreakPolicyResolver {
  resolve(eventId: string): Promise<TeamTieBreakPolicy>;
}

export interface FiledTeamEntry {
  teamId: string | null;
  teamName: string | null;
  nationCode: string | null;
  gender: ParticipantGender;
  source: 'FIRST_RESULT' | 'MIGRATED_ROSTER';
}

export interface IFiledTeamEntrySource {
  findByEventId(eventId: string): ReadonlyMap<string, FiledTeamEntry>;
}
