// SPDX-License-Identifier: Apache-2.0
import type { ResultScope } from '@/shared/ipc/contracts';

/** A result an event filed, with the competition, Lane and relay it was filed from. */
export interface EventResultLink {
  readonly id: string;
  readonly participantId: string;
  readonly sourceCompetitionId: string | null;
  readonly sourceLaneId: string | null;
  readonly relayNumber: number;
}

/** The subject a result names: an athlete with their official entry, or a Mixed Team pair. */
export interface EventResultSubject {
  readonly resultId: string;
  readonly subjectId: string;
  readonly subjectKind: 'INDIVIDUAL' | 'MIXED_TEAM';
  readonly officialName: string;
  readonly officialFamilyName: string | null;
  readonly startNumber: string | null;
  readonly issfId: string | null;
  readonly nationCode: string | null;
  readonly entryStatus: string;
  readonly remarks: string;
}

/** The result rows an event filed in its Qualification and Final result lists. */
export interface IEventResultRows {
  /** The scopes with filed results: Qualification results, then individual or Mixed Team Final results. */
  scopes(eventId: string): ResultScope[];
  /** The event's results in the scope's list; a Final lists its individual Final results. */
  links(eventId: string, scope: ResultScope): EventResultLink[];
  /** The relay of a Qualification result the competition produced for the event. */
  relay(eventId: string, competitionId: string): number | undefined;
  /** The subject of each result in the scope's list; a Final also lists its Mixed Team results. */
  subjects(eventId: string, scope: ResultScope): EventResultSubject[];
}
