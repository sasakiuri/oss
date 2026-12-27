// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import type { EventResultLink } from '@/main/modules/results';
import { selectVistaResults } from '@/main/modules/vista/application/VistaResultSelection';

const source = { competition: { competitionId: 'run', finishedAt: '2026-09-11T00:40:00.000Z' } };
const participants = [{ id: 'a' }, { id: 'b' }];
const previous = { finished: true, participants, eventRanking: { rows: [{ id: 'a' }, { id: 'another-relay' }] } };
const board = { results: [{ resultId: 'first' }, { resultId: 'second' }] };

function link(id: string, participantId: string, sourceCompetitionId: string | null = 'run'): EventResultLink {
  return { id, participantId, sourceCompetitionId, sourceLaneId: null, relayNumber: 1 };
}
const first = link('first', 'a');
const second = link('second', 'b');

describe('Vista result selection', () => {
  it('allows a partial acquisition to grow, preserving order and ignoring excluded or unrelated links', () => {
    const other = link('older', 'another-relay', 'other');
    const current = { ...source, excludedResultIds: ['withdrawn'] };
    const links = [other, second, link('withdrawn', 'a'), first];
    expect(selectVistaResults(current, participants, links, previous, board)).toEqual({
      linkedResults: [second, first],
      linkedResultIds: new Set(['second', 'first']),
      preferArchive: false,
      usePublishedResults: true,
    });
    expect(selectVistaResults(source, participants, [first], previous, board).preferArchive).toBe(false);
  });

  it.each(['later', null])('blocks publication when a current participant has a replacement from %s', (origin) => {
    const links = [first, second, link('replacement', 'b', origin)];
    expect(selectVistaResults(source, participants, links, previous, board)).toMatchObject({
      preferArchive: true,
      usePublishedResults: false,
    });
  });

  it('prefers the archive only for a missing previously published participant of a finished run', () => {
    const links = [second];
    expect(selectVistaResults(source, participants, links, previous, board)).toMatchObject({
      preferArchive: true,
      usePublishedResults: true,
    });
    for (const earlier of [null, { ...previous, finished: false }, { ...previous, eventRanking: null }]) {
      expect(selectVistaResults(source, participants, links, earlier, board).preferArchive).toBe(false);
    }
  });

  it('requires a finished run, the board and a result for a participant in this run', () => {
    const running = { competition: { ...source.competition, finishedAt: null } };
    expect(selectVistaResults(running, participants, [first], null, board).usePublishedResults).toBe(false);
    expect(selectVistaResults(source, participants, [first], null, null).usePublishedResults).toBe(false);
    const absent = [link('first', 'another-relay'), link('unpublished', 'a')];
    const selection = selectVistaResults(source, participants, absent, null, board);
    expect(selection.usePublishedResults).toBe(false);
    expect(selection.linkedResults).toEqual(absent);
  });
});
