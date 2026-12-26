// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { withoutReversed } from '@/main/domain/withoutReversed';

type Entry = { id: string; type: 'ADD' | 'REMOVE' | 'NOTE'; reverses: string | null };

describe('withoutReversed', () => {
  const history: Entry[] = [
    { id: 'a', type: 'ADD', reverses: null },
    { id: 'b', type: 'ADD', reverses: null },
    { id: 'c', type: 'REMOVE', reverses: 'a' },
    { id: 'd', type: 'NOTE', reverses: 'b' },
  ];

  it('keeps the accepted entries no reversing entry names, in history order', () => {
    expect(
      withoutReversed(history, {
        reverses: (entry) => (entry.type === 'REMOVE' ? entry.reverses : null),
        isActive: (entry) => entry.type === 'ADD',
      }).map(({ id }) => id),
    ).toEqual(['b']);
  });

  it('lets any entry reverse when the ledger says so', () => {
    expect(
      withoutReversed(history, { reverses: (entry) => entry.reverses, isActive: () => true }).map(({ id }) => id),
    ).toEqual(['c', 'd']);
  });
});
