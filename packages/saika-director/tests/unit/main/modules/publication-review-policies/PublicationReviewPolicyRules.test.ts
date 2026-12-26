// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import type { Event } from '@/main/modules/championship';
import {
  EventProfileReviewRules,
  establishedEventCodes,
} from '@/main/modules/publication-review-policies/application/EventProfileReviewRules';
import { PublicationReviewPolicyEditability } from '@/main/modules/publication-review-policies/application/PublicationReviewPolicyEditability';
import { OfficialResultLists } from '@/main/modules/result-publication';
import type { ChampionshipOfficialEntry } from '@/main/modules/results-books';

const event = (round: string, eventType = 'AR60') =>
  ({ round: { value: round }, eventType: { value: eventType }, championshipId: { value: 'meet' } }) as Event;

describe('PublicationReviewPolicyEditability', () => {
  const editability = (found: Event | null, entries: { type: string }[] = [], declaration: unknown = null) =>
    new PublicationReviewPolicyEditability(
      { findById: () => found },
      new OfficialResultLists({ findByEvent: () => entries as never }, { findByEvent: () => declaration as never }),
    );

  it('allows editing the scope of the event round until official publication', () => {
    expect(editability(event('Qualification')).canEdit('event', 'QUALIFICATION')).toBe(true);
    expect(editability(event('Final')).canEdit('event', 'FINAL')).toBe(true);
    expect(
      editability(event('Qualification'), [{ type: 'PRELIMINARY_PUBLISHED' }]).canEdit('event', 'QUALIFICATION'),
    ).toBe(true);
    expect(
      editability(event('Qualification'), [{ type: 'OFFICIAL_PUBLISHED' }]).canEdit('event', 'QUALIFICATION'),
    ).toBe(false);
  });

  it('refuses another round, a missing event and a declared Final', () => {
    expect(editability(event('Final')).canEdit('event', 'QUALIFICATION')).toBe(false);
    expect(editability(event('Qualification')).canEdit('event', 'FINAL')).toBe(false);
    expect(editability(null).canEdit('event', 'QUALIFICATION')).toBe(false);
    expect(editability(event('Final'), [], { id: 'declaration' }).canEdit('event', 'FINAL')).toBe(false);
    // A Final declaration does not freeze the Qualification policy.
    expect(editability(event('Qualification'), [], { id: 'declaration' }).canEdit('event', 'QUALIFICATION')).toBe(true);
  });

  it.each(['Elimination', 'Individual'])(
    'never lets an %s event fix its own policy, although its results are published as Qualification results',
    (round) => {
      expect(editability(event(round)).canEdit('event', 'QUALIFICATION')).toBe(false);
      expect(editability(event(round)).canEdit('event', 'FINAL')).toBe(false);
    },
  );
});

describe('EventProfileReviewRules', () => {
  const official = (id: string, role: string, extra: Partial<ChampionshipOfficialEntry> = {}) =>
    ({ id, role, officialActorId: 'actor', operation: 'APPOINT', reversesEntryId: null, ...extra }) as never;
  const rules = (found: Event | null, entries: ChampionshipOfficialEntry[] = [], inspect = vi.fn()) =>
    new EventProfileReviewRules({ findById: () => found }, { findOfficialEntries: () => entries }, { inspect });

  it('requires a profile review only outside the established event codes', () => {
    expect(establishedEventCodes.has('BR60S')).toBe(true);
    expect(establishedEventCodes.has('BP60')).toBe(true);
    expect(establishedEventCodes.size).toBeGreaterThan(10);
    for (const code of establishedEventCodes) expect(rules(event('Final', code)).required('event')).toBe(false);
    expect(rules(event('Final', 'NEW_DISCIPLINE')).required('event')).toBe(true);
    expect(() => rules(null).required('event')).toThrow('Event event not found');
  });

  it('finds the active results book certifier appointment of the signed-in operator', () => {
    const entries = [
      official('referee', 'RANGE_OFFICER'),
      official('revoked', 'TECHNICAL_DELEGATE'),
      official('revocation', 'TECHNICAL_DELEGATE', { operation: 'REVOKE', reversesEntryId: 'revoked' } as never),
      official('chair', 'RTS_JURY_CHAIR'),
    ];
    expect(rules(event('Final'), entries).certifierAppointment('event', 'actor')).toBe('chair');
    expect(rules(event('Final'), entries).certifierAppointment('event', 'other')).toBeNull();
    expect(rules(null, entries).certifierAppointment('event', 'actor')).toBeNull();
  });

  it('inspects a filed review against the event', () => {
    const found = event('Final', 'NEW_DISCIPLINE');
    const inspect = vi.fn(() => ({ status: 'VERIFIED' }) as never);
    expect(rules(found, [], inspect).inspect('event', 'FINAL', 'file')).toEqual({ status: 'VERIFIED' });
    expect(inspect).toHaveBeenCalledWith(found, 'FINAL', 'file');
    expect(() => rules(null).inspect('event', 'FINAL', 'file')).toThrow('Event event not found');
  });
});
