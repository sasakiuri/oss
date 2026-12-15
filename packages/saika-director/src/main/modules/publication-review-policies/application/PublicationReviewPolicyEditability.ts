// SPDX-License-Identifier: MIT
import type { IEventRepository } from '@/main/modules/championship';
import type { ResultScope } from '@/shared/ipc/contracts';

/** The publication entries and Final declaration that freeze an event's publication review policy. */
export interface PublicationPolicyHistory {
  findByEvent(eventId: string, scope: ResultScope): readonly { readonly type: string }[];
}
export interface FinalDeclarations {
  findByEvent(eventId: string): unknown;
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
    private readonly publications: PublicationPolicyHistory,
    private readonly declarations: FinalDeclarations,
  ) {}

  canEdit(eventId: string, scope: ResultScope): boolean {
    const event = this.events.findById(eventId);
    if (!event || event.round.value !== (scope === 'FINAL' ? 'Final' : 'Qualification')) return false;
    return (
      !this.publications.findByEvent(eventId, scope).some((entry) => entry.type === 'OFFICIAL_PUBLISHED') &&
      (scope !== 'FINAL' || this.declarations.findByEvent(eventId) === null)
    );
  }
}
