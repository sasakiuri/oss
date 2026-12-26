// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { readVistaLaneAlias } from '@/main/modules/vista/application/readVistaLaneAlias';

function identityWith(laneAlias?: string) {
  return { laneAlias: () => laneAlias };
}

describe('readVistaLaneAlias', () => {
  it('returns the saved alias', () => {
    expect(readVistaLaneAlias(identityWith('Lane Seven'))).toBe('Lane Seven');
  });

  it('returns null without a saved alias', () => {
    expect(readVistaLaneAlias(identityWith(''))).toBeNull();
    expect(readVistaLaneAlias(identityWith())).toBeNull();
  });

  it('accepts an alias that leaves room for the event in a 2048-character label', () => {
    expect(readVistaLaneAlias(identityWith('x'.repeat(1792)))).toBe('x'.repeat(1792));
  });

  it('returns null for an alias Vista could not carry in its names and labels', () => {
    expect(readVistaLaneAlias(identityWith('x'.repeat(1793)))).toBeNull();
    expect(readVistaLaneAlias(identityWith('x'.repeat(4096)))).toBeNull();
  });
});
