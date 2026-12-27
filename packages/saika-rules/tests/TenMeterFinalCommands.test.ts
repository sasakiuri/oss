// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { ISSF_2026_AR60_FINAL, type RuleStage } from '../src';
import { build10mFinalCommands } from '../src/issf-2026/finalCommandScript';

const stages = ISSF_2026_AR60_FINAL.capabilities.courseOfFire.stages;
const preparation = { ...stages[0]!, timer: { mode: 'stage', durationSeconds: 120 } } as const;

function match(id: string, shots: number[], durationSeconds = 75): RuleStage {
  return {
    ...stages[1]!,
    id,
    series: shots.map((count) => ({ shots: count })),
    timer: { mode: 'series', durationSeconds },
  };
}

function commands(...course: RuleStage[]) {
  return build10mFinalCommands({
    idPrefix: 'test',
    callToLineLeadSeconds: 500,
    takePositionsLeadSeconds: 250,
    stages: [preparation, ...course],
    ruleReferences: {
      reporting: 'report',
      callToLine: 'line',
      preparation: 'preparation',
      multiShot: 'series',
      singleShot: 'single',
      checkpoint: 'elimination',
      completion: 'results',
      shootOff: 'tie',
    },
  });
}

describe('10m Final command order', () => {
  it('uses the preparation timer and keeps the warning relative to its own stop', () => {
    const result = commands(match('FIRST', [1]));
    expect(result.preparationAndSightingSeconds).toBe(120);
    expect(result.preparationWarningsAtRemainingSeconds).toEqual([30]);
    expect(
      result.finalScript.main.filter((step) => step.id.startsWith('test.preparation-')).map((step) => step.timing),
    ).toEqual([
      { mode: 'SCHEDULED_START_OFFSET', offsetSeconds: -185 },
      { mode: 'SCHEDULED_START_OFFSET', offsetSeconds: -95 },
      { mode: 'SCHEDULED_START_OFFSET', offsetSeconds: -65 },
    ]);
  });

  it('skips empty and non-match stages without renumbering LOAD, START or STOP targets', () => {
    const { main } = commands(match('EMPTY', []), match('A', [3]), preparation, match('B', [1], 42)).finalScript;
    const firing = main.filter(({ effect }) => 'purpose' in effect && effect.purpose === 'MATCH');
    expect(firing.map((step) => step.id)).toEqual([
      'test.load-A-1',
      'test.start-A-1',
      'test.stop-A-1',
      'test.load-B-1',
      'test.start-B-1',
      'test.stop-B-1',
    ]);
    expect(firing.map(({ effect }) => 'target' in effect && effect.target)).toEqual([
      ...Array(3).fill({ stageId: 'A', stageIndex: 2, seriesIndex: 0 }),
      ...Array(3).fill({ stageId: 'B', stageIndex: 4, seriesIndex: 0 }),
    ]);
    expect(firing[0]).toMatchObject({
      timing: { mode: 'SCHEDULED_START_OFFSET', offsetSeconds: -5 },
      ruleReference: 'series',
    });
    expect(firing[2]).toMatchObject({
      text: 'STOP',
      timing: { mode: 'TIME_OR_ALL_SHOTS', durationSeconds: 75, shotsPerParticipant: 3 },
    });
    expect(firing[3]).toMatchObject({ timing: { mode: 'MANUAL' }, ruleReference: 'single' });
    expect(firing[4]).toMatchObject({
      timing: { mode: 'AFTER_PREVIOUS', delaySeconds: 5 },
      effect: { durationSeconds: 42, shotsPerParticipant: 1 },
    });
    expect(firing[5]).toMatchObject({ text: 'STOP ... UNLOAD' });
  });

  it('counts match shots across stages, checks safety before commentary and closes before declaring results', () => {
    const elimination = { athletesPerCheckpoint: 1, checkpointUnit: 'series', tieResolution: 'shoot-off' } as const;
    const { main, shootOff } = commands(match('A', [5, 5]), { ...match('B', [1, 1]), elimination }).finalScript;
    const ids = main.map((step) => step.id);
    expect(ids.slice(ids.indexOf('test.stop-B-1'))).toEqual([
      'test.stop-B-1',
      'test.checkpoint-11',
      'test.safety-11',
      'test.commentary-B-1',
      'test.load-B-2',
      'test.start-B-2',
      'test.stop-B-2',
      'test.checkpoint-12',
      'test.safety-12',
      'test.completion-clearance',
      'test.declare-results',
      'test.medallist-presentation',
    ]);
    expect(shootOff.map(({ effect }) => effect.type)).toEqual([
      'NONE',
      'LOAD',
      'OPEN_FIRING',
      'CLOSE_FIRING',
      'NONE',
      'CHECKPOINT',
    ]);
    expect(shootOff.every((step) => step.ruleReference === 'tie')).toBe(true);
  });

  it('requires a match series even if the definition has several stages', () => {
    expect(() => commands(match('EMPTY', []), preparation)).toThrow(
      'A Final command script requires at least one MATCH series',
    );
  });
});
