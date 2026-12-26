// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { isParticipantDropValid } from '@/renderer/presentation/hooks/useGridDragDrop';

describe('isParticipantDropValid', () => {
  it('preserves same-cell drops and rejects out-of-range moves without changing the grid', () => {
    const grid = [['A', 'A']];
    const source = { relayIdx: 0, fpIdx: 0 };
    expect(isParticipantDropValid(grid, 'A', 0, 0, source)).toBe(true);
    expect(isParticipantDropValid(grid, 'A', 1, 0, source)).toBe(false);
    expect(isParticipantDropValid(grid, 'A', 0, 1, { ...source, fpIdx: 2 })).toBe(false);
    expect(grid).toEqual([['A', 'A']]);
  });
  it('rejects adding a participant who is already assigned to another relay', () => {
    expect(isParticipantDropValid([['participant-1'], [null]], 'participant-1', 1, 0, null)).toBe(false);
  });

  it('rejects a move from an empty or changed source', () => {
    const source = { relayIdx: 0, fpIdx: 0 };
    expect(isParticipantDropValid([[null, null]], 'participant-1', 0, 1, source)).toBe(false);
    expect(isParticipantDropValid([['participant-2', null]], 'participant-1', 0, 1, source)).toBe(false);
  });

  it('allows adding an unassigned participant', () => {
    expect(isParticipantDropValid([['participant-1'], [null]], 'participant-2', 1, 0, null)).toBe(true);
  });

  it('allows moving an assigned participant between relays', () => {
    expect(
      isParticipantDropValid(
        [
          ['participant-1', null],
          ['participant-2', null],
        ],
        'participant-1',
        1,
        0,
        { relayIdx: 0, fpIdx: 0 },
      ),
    ).toBe(true);
  });

  it('rejects a swap that would duplicate the displaced participant', () => {
    expect(
      isParticipantDropValid(
        [
          ['participant-1', 'participant-2'],
          ['participant-2', null],
        ],
        'participant-1',
        1,
        0,
        { relayIdx: 0, fpIdx: 0 },
      ),
    ).toBe(false);
  });
});
