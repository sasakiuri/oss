import type {
  IParticipantEligibilityReader,
  ParticipantEligibilityAssessment,
} from '@/main/shared-infra/operations/ParticipantEligibility';

import type { IAthleteEntryReferenceSource } from '../application/AthleteEntryReferenceSource';
import { getActiveAthleteIdentityLinks } from '../domain/AthleteIdentityLink';
import type { IAthleteSanctionRepository } from '../domain/IAthleteSanctionRepository';
import { groupApplicableDecisions, selectEffectiveSanction } from '../domain/SanctionDecision';

/** Answers assignment eligibility from sanctions without exposing sanction storage to Lane modules. */
export class AthleteSanctionParticipantEligibilityReader implements IParticipantEligibilityReader {
  constructor(
    private readonly repository: IAthleteSanctionRepository,
    private readonly entries: IAthleteEntryReferenceSource,
  ) {}

  assess(participantId: string): ParticipantEligibilityAssessment {
    const participant = this.entries.findParticipant(participantId);
    if (!participant) return eligibleAssessment(participantId);

    return (
      this.blockedParticipants(participant, [participantId]).get(participantId) ?? eligibleAssessment(participantId)
    );
  }
  blockedForEvent(
    eventId: string,
    participantIds: readonly string[],
  ): ReadonlyMap<string, ParticipantEligibilityAssessment> {
    if (!participantIds.length) return new Map();
    const event = this.entries.findEvent(eventId);
    return event ? this.blockedParticipants(event, participantIds) : new Map();
  }
  private blockedParticipants(
    { eventId, championshipId }: { eventId: string; championshipId: string },
    participantIds: readonly string[],
  ): ReadonlyMap<string, ParticipantEligibilityAssessment> {
    const pending = new Set(participantIds);
    const blocked = new Map<string, ParticipantEligibilityAssessment>();
    const links = getActiveAthleteIdentityLinks(this.repository.findLinkEntriesByChampionship(championshipId)).filter(
      (link) => pending.delete(link.participantId),
    );
    if (!links.length) return blocked;
    const decisions = groupApplicableDecisions(this.repository.findDecisionsByChampionship(championshipId), eventId);
    for (const { participantId, athleteIdentityId } of links) {
      const applicable = decisions.get(athleteIdentityId);
      if (!applicable) continue;
      const effective = selectEffectiveSanction(applicable);
      if (!effective) continue;
      blocked.set(participantId, {
        participantId,
        eligible: false,
        blockingCode: effective.classificationCode,
        decisionIds: applicable.map((decision) => decision.id),
        reason: effective.publicRemark,
      });
    }
    return blocked;
  }
}

function eligibleAssessment(participantId: string): ParticipantEligibilityAssessment {
  return { participantId, eligible: true, blockingCode: null, decisionIds: [], reason: null };
}
