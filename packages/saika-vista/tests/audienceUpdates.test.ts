// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { applyAudienceUpdate, audienceUpdate, AudienceUpdateSchema, versionOf } from '../src/shared/audienceUpdates';
import type { AudienceState } from '../src/shared/model';

import { screenConfig, snapshot } from './fixtures';

function display(): AudienceState {
  return {
    config: screenConfig(),
    identifyUntil: 0,
    entries: ['a', 'b', 'c'].map((subjectId) => ({
      snapshot: { ...snapshot(), subjectId },
      state: 'live',
      receivedAt: 1_000,
      error: null,
    })),
  };
}

function transfer(previous: AudienceState, state: AudienceState) {
  const versions = previous.entries.map(({ snapshot }) => versionOf(snapshot));
  const wire = audienceUpdate(state, versions);
  const response = AudienceUpdateSchema.parse(structuredClone(wire));
  expect(applyAudienceUpdate(previous, response)).toEqual(state);
  return response.entries;
}

describe('audience refreshes', () => {
  it('sends just the changed history and updates all receipts, the selection and the overlay together', () => {
    const previous = display();
    const next = structuredClone(previous);
    next.config = screenConfig(2);
    next.identifyUntil = 5_500;
    const [first, second, third] = next.entries;
    first!.snapshot.capturedAt = 950;
    first!.state = 'syncing';
    first!.error = 'Waiting';
    second!.snapshot.revision++;
    second!.snapshot.participants[0]!.total = 0;
    third!.receivedAt = 3000;
    const entries = transfer(previous, next);
    expect(entries.map((entry) => 'snapshot' in entry)).toEqual([false, true, false]);
    expect(previous.entries[0]?.state).toBe('live');
    expect(previous.entries[2]?.receivedAt).toBe(1000);
  });

  it.each(['sourceId', 'subjectId', 'generation'] as const)('never shares histories across a change in %s', (field) => {
    const previous = display();
    const next = structuredClone(previous);
    next.entries[0]!.snapshot[field] = 'replacement';
    expect(transfer(previous, next)[0]).toHaveProperty('snapshot');
  });

  it('does not retain removed subjects or reuse data by position after reordering', () => {
    const previous = display();
    const next = structuredClone(previous);
    next.entries.shift();
    expect(transfer(previous, next).every((entry) => 'snapshot' in entry)).toBe(true);
    const cleared = { ...next, entries: [] };
    expect(transfer(next, cleared)).toEqual([]);
    expect(transfer(cleared, next)).toHaveLength(2);
  });

  it('refuses to reconstruct a receipt without the matching previous snapshot', () => {
    const state = display();
    const update = audienceUpdate(
      state,
      state.entries.map(({ snapshot }) => versionOf(snapshot)),
    );
    expect(() => applyAudienceUpdate({ ...state, entries: [] }, update)).toThrow('revision');
    expect(() => applyAudienceUpdate({ ...state, entries: [...state.entries].reverse() }, update)).toThrow('revision');
  });
});
