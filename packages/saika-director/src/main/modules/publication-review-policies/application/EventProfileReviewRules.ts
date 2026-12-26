// SPDX-License-Identifier: Apache-2.0
import {
  ISSF_2026_10M_RULE_PACKS,
  ISSF_2026_10M_MIXED_RULE_PACKS,
  ISSF_2026_25M_PISTOL_RULE_PACKS,
  ISSF_2026_50M_PISTOL_RULE_PACKS,
  ISSF_2026_50M_RIFLE_RULE_PACKS,
  JRSF_2026_RULE_PACKS,
} from '@sasakiuri/saika-rules';
import type { Event, IEventRepository } from '@/main/modules/championship';
import {
  activeChampionshipOfficials,
  isResultsBookCertifier,
  type IChampionshipOfficialLedger,
} from '@/main/modules/results-books';
import type { ResultScope } from '@/shared/ipc/contracts';

import type { EventProfileReview, ProfileReviewResult } from './PublicationReviewPolicyService';

/**
 * The event codes whose publication coverage was established before profile reviews; a display name or a newly
 * registered discipline does not extend it.
 */
export const establishedEventCodes: ReadonlySet<string> = new Set([
  'BR60S',
  'BP60',
  ...[
    ...ISSF_2026_10M_RULE_PACKS,
    ...ISSF_2026_10M_MIXED_RULE_PACKS,
    ...ISSF_2026_25M_PISTOL_RULE_PACKS,
    ...ISSF_2026_50M_PISTOL_RULE_PACKS,
    ...ISSF_2026_50M_RIFLE_RULE_PACKS,
    ...JRSF_2026_RULE_PACKS,
  ].map((p) => p.eventCode),
]);

/** Reads a filed profile review of an event's results. */
export interface ProfileReviewFiles {
  inspect(event: Event, scope: ResultScope, fileId: string): ProfileReviewResult;
}

/** Events outside the established codes need a profile review, certified by a results book certifier. */
export class EventProfileReviewRules implements EventProfileReview {
  constructor(
    private readonly events: Pick<IEventRepository, 'findById'>,
    private readonly appointments: Pick<IChampionshipOfficialLedger, 'findOfficialEntries'>,
    private readonly files: ProfileReviewFiles,
  ) {}

  required(eventId: string): boolean {
    return !establishedEventCodes.has(this.event(eventId).eventType.value);
  }

  certifierAppointment(eventId: string, actorId: string): string | null {
    const event = this.events.findById(eventId);
    if (!event) return null;
    return (
      activeChampionshipOfficials(this.appointments.findOfficialEntries(event.championshipId.value)).find(
        (entry) => entry.officialActorId === actorId && isResultsBookCertifier(entry.role),
      )?.id ?? null
    );
  }

  inspect(eventId: string, scope: ResultScope, fileId: string): ProfileReviewResult {
    return this.files.inspect(this.event(eventId), scope, fileId);
  }

  private event(eventId: string): Event {
    const event = this.events.findById(eventId);
    if (!event) throw new Error(`Event ${eventId} not found`);
    return event;
  }
}
