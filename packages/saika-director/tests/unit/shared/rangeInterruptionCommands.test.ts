import { describe, expect, it } from 'vitest';

import { pendingRangeCommandLaneIds, type RangeCommandScope } from '@/shared/rangeInterruptionCommands';

const scope: RangeCommandScope = { operation: 'PAUSE', competitionId: 'competition', targetLaneIds: ['a', 'b', 'c'] };
const batch = (outcomes: Record<string, 'done' | 'error' | 'timeout'>, overrides: Partial<typeof scope> = {}) => ({
  ...scope,
  ...overrides,
  outcomes: Object.entries(outcomes).map(([laneId, status]) => ({ laneId, status })),
});

describe('pendingRangeCommandLaneIds', () => {
  it('leaves the Lanes whose latest outcome in the scope is not an acknowledgement', () => {
    const batches = [batch({ a: 'done', b: 'timeout', c: 'error' }), batch({ b: 'done', c: 'timeout' })];
    expect(pendingRangeCommandLaneIds(batches, scope)).toEqual(['c']);
    expect(pendingRangeCommandLaneIds([...batches, batch({ c: 'done' })], scope)).toEqual([]);
  });

  it('ignores batches of another operation, competition or set of Lanes, but not their order', () => {
    const batches = [
      batch({ a: 'done', b: 'done', c: 'done' }, { operation: 'RESUME' }),
      batch({ a: 'done', b: 'done', c: 'done' }, { competitionId: 'other' }),
      batch({ a: 'done', b: 'done' }, { targetLaneIds: ['a', 'b'] }),
      batch({ a: 'done' }, { targetLaneIds: ['c', 'b', 'a'] }),
    ];
    expect(pendingRangeCommandLaneIds(batches, scope)).toEqual(['b', 'c']);
  });
});
