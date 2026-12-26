// SPDX-License-Identifier: Apache-2.0
import type { IEventRepository } from '@/main/modules/championship';
import type { ResultScope } from '@/shared/ipc/contracts';

/** Whether result-publication recorded the scope's results as Official (published, or declared final). */
export interface OfficialResults {
  isOfficial(eventId: string, scope: ResultScope): boolean;
}

/**
 * A policy can be edited for the result scope of the event's own round until its results are officially
 * published, and for a Final also until the Final results are declared. Only Qualification and Final round events
 * have an editable policy: an Elimination or Individual round event publishes Qualification results but always
 * follows the shared defaults.
 */
export class PublicationReviewPolicyEditability {
  constructor(
    private readonly events: Pick<IEventRepository, 'findById'>,
    private readonly officialResults: OfficialResults,
  ) {}

  canEdit(eventId: string, scope: ResultScope): boolean {
    const event = this.events.findById(eventId);
    if (!event || event.round.value !== (scope === 'FINAL' ? 'Final' : 'Qualification')) return false;
    return !this.officialResults.isOfficial(eventId, scope);
  }
}
