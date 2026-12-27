// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';

import { JRSF_2026_RULE_PACKS } from '../src';
import { LOCAL_BEAM_QUALIFICATIONS } from '../src/localBeam';

it('keeps local qualifications separate from the JRSF pack catalog', () => {
  expect(Object.isFrozen(LOCAL_BEAM_QUALIFICATIONS)).toBe(true);
  for (const [code, course] of Object.entries(LOCAL_BEAM_QUALIFICATIONS)) {
    expect(JRSF_2026_RULE_PACKS.some((pack) => pack.eventCode === code)).toBe(false);
    expect(Object.isFrozen(course)).toBe(true);
    expect(course.seriesCount * course.shotsPerSeries).toBe(60);
    expect(course.sightingSeconds).toBe(600);
    expect(course.matchSeconds).toBe(2700);
  }
  expect(LOCAL_BEAM_QUALIFICATIONS.BR60S).toMatchObject({ discipline: 'BEAM_RIFLE_10M', scoring: 'DECIMAL' });
  expect(LOCAL_BEAM_QUALIFICATIONS.BP60).toMatchObject({ discipline: 'BEAM_PISTOL_10M', scoring: 'RING' });
});
