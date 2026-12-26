// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  gridAssignments,
  gridFromAssignments,
  planLocalFill,
  resizeGrid,
  sameAssignments,
} from '@/renderer/presentation/features/championship/assignmentGrid';
import type { ParticipantDto } from '@/shared/ipc/contracts';

function entry(id: string, sortOrder: number, entryStatus?: ParticipantDto['entryStatus']): ParticipantDto {
  return { id, sortOrder, entryStatus, playerName: id, affiliation: '', logoPath: null };
}

describe('local firing point assignments', () => {
  it('fills gaps in relay and point order without moving entries or mutating the grid or list', () => {
    const rows = [
      { relayNumber: 1, firingPointNumber: 2, participantId: 'fixed' },
      { relayNumber: 2, firingPointNumber: 3, participantId: 'fixed-dns' },
    ];
    const state = gridFromAssignments(rows);
    const entries = [
      entry('fixed', 0),
      entry('third', 3, 'RPO'),
      entry('fixed-dns', 5, 'DNS'),
      entry('second', 2, 'MQS'),
      entry('first', 1),
      entry('fourth', 4, 'OOC'),
    ];
    const plan = planLocalFill(state, entries);
    expect(plan).toMatchObject({ vacancies: 4, waiting: 4, additions: 4, excluded: 1 });
    expect(plan.assignedNonStarters).toEqual(['fixed-dns']);
    expect(plan.preview.grid).toEqual([
      ['first', 'fixed', 'second'],
      ['third', 'fourth', 'fixed-dns'],
    ]);
    expect(gridAssignments(state)).toEqual(rows);
    expect(entries.map(({ id }) => id)).toEqual(['fixed', 'third', 'fixed-dns', 'second', 'first', 'fourth']);
    expect(planLocalFill(plan.preview, entries).additions).toBe(0);
  });

  it('skips every non-starter category and leaves excess points vacant', () => {
    const entries = [
      entry('a', 0, 'DNS'),
      entry('b', 1, 'DNF'),
      entry('c', 2, 'DSQ'),
      entry('d', 3, 'DQB'),
      entry('e', 4, 'COMPETING'),
    ];
    const state = resizeGrid(gridFromAssignments([]), 1, 3);
    const plan = planLocalFill(state, entries);
    expect(plan).toMatchObject({ vacancies: 3, waiting: 1, additions: 1, excluded: 4 });
    expect(gridAssignments(plan.preview)).toEqual([{ relayNumber: 1, firingPointNumber: 1, participantId: 'e' }]);
  });

  it('keeps overflow in entry order for a later relay and never replaces an occupied point', () => {
    const entries = [entry('a', 0), entry('b', 1), entry('c', 2)];
    const first = planLocalFill(gridFromAssignments([]), entries);
    expect(first).toMatchObject({ vacancies: 1, waiting: 3, additions: 1 });
    expect(first.preview.grid).toEqual([['a']]);
    expect(planLocalFill(first.preview, entries)).toMatchObject({ vacancies: 0, waiting: 2, additions: 0 });
    expect(planLocalFill(resizeGrid(first.preview, 3, 1), entries).preview.grid).toEqual([['a'], ['b'], ['c']]);
  });

  it('counts each participant id once even when the entry is repeated', () => {
    const entries = [entry('a', 0), entry('a', 0), entry('b', 1)];
    const plan = planLocalFill(resizeGrid(gridFromAssignments([]), 1, 3), entries);
    expect(plan.preview.grid).toEqual([['a', 'b', null]]);
    expect(plan.waiting).toBe(2);
  });

  it('compares saved placements independently of regenerated database ids', () => {
    const first = { id: 'row1', relayNumber: 1, firingPointNumber: 2, participantId: 'a' };
    const refreshed = { ...first, id: 'row2' };
    expect(sameAssignments([first], [refreshed])).toBe(true);
    expect(sameAssignments([first], [{ ...first, participantId: 'b' }])).toBe(false);
    expect(sameAssignments([first], [{ ...first, relayNumber: 2 }])).toBe(false);
    expect(sameAssignments([first], [{ ...first, firingPointNumber: 1 }])).toBe(false);
  });
});
