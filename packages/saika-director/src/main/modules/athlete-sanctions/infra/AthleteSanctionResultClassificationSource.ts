import type { IResultClassificationOverlaySource, ResultClassificationOverlay } from '@/main/modules/results';

import type { IAthleteEntryReferenceSource } from '../application/AthleteEntryReferenceSource';
import { getActiveAthleteIdentityLinks } from '../domain/AthleteIdentityLink';
import type { IAthleteSanctionRepository } from '../domain/IAthleteSanctionRepository';
import { groupApplicableDecisions, selectEffectiveSanction } from '../domain/SanctionDecision';

/** Projects append-only sanctions through the result module's consumer-owned port. */
export class AthleteSanctionResultClassificationSource implements IResultClassificationOverlaySource {
  constructor(
    private readonly repository: IAthleteSanctionRepository,
    private readonly entries: IAthleteEntryReferenceSource,
  ) {}

  findByEventId(eventId: string): readonly ResultClassificationOverlay[] {
    const event = this.entries.findEvent(eventId);
    if (!event) return [];

    const identityByParticipant = new Map(
      getActiveAthleteIdentityLinks(this.repository.findLinkEntriesByChampionship(event.championshipId)).map((link) => [
        link.participantId,
        link.athleteIdentityId,
      ]),
    );
    const decisionsByIdentity = groupApplicableDecisions(
      this.repository.findDecisionsByChampionship(event.championshipId),
      eventId,
    );

    return this.entries.findParticipantsByEvent(eventId).flatMap((participant) => {
      const identityId = identityByParticipant.get(participant.participantId);
      const decisions = identityId ? decisionsByIdentity.get(identityId) : undefined;
      const effective = decisions ? selectEffectiveSanction(decisions) : null;
      if (!decisions || !effective) return [];

      return [
        {
          participantId: participant.participantId,
          classificationCode: effective.classificationCode,
          decisionIds: decisions.map((decision) => decision.id),
          publicRemarks: decisions.map((decision) => decision.publicRemark),
        },
      ];
    });
  }
}
