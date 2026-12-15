import type { IEventDefinitionReader } from '@/main/modules/championship';

import type { ITeamTieBreakPolicyResolver } from '../application/TeamResultPorts';
import type { TeamTieBreakPolicy } from '../domain/TeamResultPolicy';

/** Adapts the competition definition pinned to an event into a team-ranking policy. */
export class CompetitionTypeTeamTieBreakPolicyResolver implements ITeamTieBreakPolicyResolver {
  constructor(
    private readonly events: Pick<IEventDefinitionReader, 'get'>,
    private readonly fallback: TeamTieBreakPolicy = 'ISSF_FULL_RING',
  ) {}

  async resolve(eventId: string): Promise<TeamTieBreakPolicy> {
    return this.events.get(eventId).resultFormat.tieBreakPolicy ?? this.fallback;
  }
}
