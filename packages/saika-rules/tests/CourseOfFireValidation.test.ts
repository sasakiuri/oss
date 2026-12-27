// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { defineRulePack, ISSF_2026_AR60, type RulePack } from '../src';

const { capabilities } = ISSF_2026_AR60;
const { courseOfFire, ranking } = capabilities;
const preparation = courseOfFire.stages.filter((stage) => stage.phase === 'PREPARATION');
const match = courseOfFire.stages.find((stage) => stage.phase === 'MATCH')!;

function defineCourse(course: Partial<typeof courseOfFire>, totals: Partial<typeof ranking> = {}): RulePack {
  return defineRulePack({
    ...ISSF_2026_AR60,
    capabilities: {
      ...capabilities,
      qualificationMalfunction: undefined,
      courseOfFire: { ...courseOfFire, ...course },
      ranking: { ...ranking, ...totals },
    },
  });
}

describe('course of fire validation', () => {
  it('requires a scored series even if the supplied totals agree with the empty match', () => {
    expect(() => defineCourse({ stages: preparation }, { totalShots: 0, totalSeries: 0 })).toThrow(
      'courseOfFire total match shots',
    );
  });

  it('rejects an unsafe individual series and overflow when adding individually safe counts', () => {
    const unsafe = Number.MAX_SAFE_INTEGER + 1;
    const one = { ...match, series: [{ shots: unsafe }] };
    const two = { ...match, series: [{ shots: Number.MAX_SAFE_INTEGER }, { shots: 1 }] };
    expect(() => defineCourse({ stages: [one] }, { totalShots: unsafe, totalSeries: 1 })).toThrow('series shots');
    expect(() => defineCourse({ stages: [two] }, { totalShots: unsafe, totalSeries: 2 })).toThrow(
      'courseOfFire total match shots',
    );
  });

  it.each([
    [{ minimumParticipants: -1 }, 'minimumParticipants'],
    [{ minimumParticipants: 1.5 }, 'minimumParticipants'],
    [{ maximumParticipants: 0 }, 'maximumParticipants'],
    [{ maximumParticipants: Number.MAX_SAFE_INTEGER + 1 }, 'maximumParticipants'],
    [{ minimumParticipants: 9, maximumParticipants: 8 }, 'must not exceed'],
  ] as const)('rejects an unusable participant interval %j', (bounds, reason) => {
    expect(() => defineCourse(bounds)).toThrow(reason);
  });

  it.each([{ minimumParticipants: 1 }, { maximumParticipants: 1 }, { minimumParticipants: 8, maximumParticipants: 8 }])(
    'supports one-sided and exact participant counts %j',
    (bounds) => {
      expect(defineCourse(bounds).capabilities.courseOfFire).toMatchObject(bounds);
    },
  );
});
