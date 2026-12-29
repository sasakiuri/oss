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
  it.each([
    ['phase', 'PAUSE'],
    ['requiresNewSession', 'false'],
    ['seriesTransition', 'UNKNOWN'],
  ] as const)('rejects an unsupported stage %s before projecting the course', (key, value) => {
    const stage = structuredClone(preparation[0]!);
    Object.assign(stage, { [key]: value });
    expect(() => defineCourse({ stages: [stage, match] })).toThrow(key);
  });

  it('rejects a timer mode that would leave the Lane series undefined', () => {
    const stage = structuredClone(match);
    Object.assign(stage.timer, { mode: 'STOPWATCH' });
    expect(() => defineCourse({ stages: [stage] })).toThrow('timer.mode');
  });

  it('requires an explicit boolean relay flag', () => {
    const course = structuredClone(courseOfFire);
    Object.assign(course, { hasRelays: 'false' });
    expect(() => defineCourse(course)).toThrow('hasRelays');
  });

  it.each([
    ['timer', 'timer.mode'],
    ['elimination', 'checkpointUnit'],
  ])('rejects null instead of a stage %s', (field, message) => {
    const stage = structuredClone(match);
    Object.assign(stage, { [field]: null });
    expect(() => defineCourse({ stages: [stage] })).toThrow(message);
  });

  it.each(['position', 'targetModeControl', 'purpose'] as const)('rejects an unsupported series %s', (field) => {
    const stage = structuredClone(match);
    Object.assign(stage.series[0]!, { [field]: 'UNKNOWN' });
    // An unknown purpose used to contribute shots but not a series to the totals.
    const totalSeries = ranking.totalSeries - (field === 'purpose' ? 1 : 0);
    expect(() => defineCourse({ stages: [stage] }, { totalSeries })).toThrow(field);
  });

  it.each(['checkpointUnit', 'tieResolution'] as const)('rejects an unsupported elimination %s', (field) => {
    const elimination = { athletesPerCheckpoint: 1, checkpointUnit: 'series', tieResolution: 'shoot-off' } as const;
    Object.assign(elimination, { [field]: 'UNKNOWN' });
    expect(() => defineCourse({ stages: [{ ...match, elimination }] })).toThrow(field);
  });

  it('distinguishes an empty course from an empty stage', () => {
    expect(() => defineCourse({ stages: [] })).toThrow('courseOfFire.stages must not be empty');
    expect(() => defineCourse({ stages: [{ ...match, series: [] }] })).toThrow(
      `Stage ${match.id} must contain a series`,
    );
  });

  it('validates a stage gauge override independently of its scoring face', () => {
    expect(() => defineCourse({ stages: [{ ...match, scoringGaugeProfileId: ' ' }] })).toThrow(
      `Stage ${match.id} scoringGaugeProfileId is required`,
    );
  });

  it('keeps the default elimination interval implicit', () => {
    const elimination = { athletesPerCheckpoint: 1, checkpointUnit: 'series', tieResolution: 'shoot-off' } as const;
    const course = defineCourse({ stages: [{ ...match, elimination }] }).capabilities.courseOfFire;
    expect(course.stages[0]!.elimination).toEqual(elimination);
  });

  it('counts match series across stages without counting preparation or a change of position', () => {
    const stages = [
      { ...preparation[0]!, series: [{ shots: 5 }] },
      {
        ...match,
        series: [{ shots: 4 }, { shots: 0, purpose: 'POSITION_CHANGE_AND_SIGHTING', position: 'STANDING' }],
      },
      { ...match, id: 'STANDING', series: [{ purpose: 'MATCH', shots: 3 }, { shots: 1 }] },
    ] as const;
    const totals = { totalShots: 8, totalSeries: 3 };
    expect(defineCourse({ stages }, totals).capabilities.ranking).toMatchObject(totals);
    expect(() => defineCourse({ stages }, { totalShots: 13, totalSeries: 5 })).toThrow(
      'ranking.totalShots must equal the course of fire total (8)',
    );
    expect(() => defineCourse({ stages }, { ...totals, totalSeries: 4 })).toThrow(
      'ranking.totalSeries must equal the course of fire total (3)',
    );
  });

  it('validates stage identity before its series and series before optional profiles', () => {
    const invalid = { ...match, series: [{ shots: 0 }], targetProfileId: ' ' };
    expect(() => defineCourse({ stages: [match, invalid] })).toThrow('courseOfFire.stages must have unique IDs');
    expect(() => defineCourse({ stages: [invalid] })).toThrow('zero shots only for position change and sighting');
  });

  it.each([
    { shots: 0, purpose: 'POSITION_CHANGE_AND_SIGHTING' },
    { shots: 1, purpose: 'POSITION_CHANGE_AND_SIGHTING', position: 'STANDING' },
  ] as const)('rejects an invalid change of position %j', (series) => {
    expect(() => defineCourse({ stages: [{ ...match, series: [series] }] })).toThrow(
      'position-change series requires a MATCH stage, zero shots, and position',
    );
  });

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
