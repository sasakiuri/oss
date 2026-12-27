import type { RuleCommandScriptStep, RuleCommandSeriesTarget } from '../RulePack';

const NO_EFFECT = { type: 'NONE' } as const;

export function step(
  prefix: string,
  suffix: string,
  actor: RuleCommandScriptStep['actor'],
  kind: RuleCommandScriptStep['kind'],
  text: string,
  ruleReference: string,
  timing: RuleCommandScriptStep['timing'],
): RuleCommandScriptStep {
  return { id: `${prefix}.${suffix}`, actor, kind, text, ruleReference, timing, effect: NO_EFFECT };
}

export function withEffect(
  source: RuleCommandScriptStep,
  effect: RuleCommandScriptStep['effect'],
): RuleCommandScriptStep {
  return { ...source, effect };
}

export function checkpoint(
  prefix: string,
  suffix: string,
  afterMatchShot: number,
  text: string,
  ruleReference: string,
): RuleCommandScriptStep {
  return withEffect(step(prefix, suffix, 'OFFICIAL', 'CHECK', text, ruleReference, { mode: 'MANUAL' }), {
    type: 'CHECKPOINT',
    afterMatchShot,
  });
}

interface MatchSeriesCommands {
  readonly target: RuleCommandSeriesTarget;
  readonly durationSeconds: number;
  readonly shotsPerParticipant: number;
  readonly loadText: string;
  readonly loadTiming: RuleCommandScriptStep['timing'];
  readonly startTiming?: RuleCommandScriptStep['timing'];
  readonly unload: boolean;
}

/** The LOAD, START and STOP commands address the same series and share a single firing window. */
export function matchSeriesSteps(
  prefix: string,
  suffix: string,
  reference: string,
  series: MatchSeriesCommands,
): RuleCommandScriptStep[] {
  const { target, durationSeconds, shotsPerParticipant, loadText, loadTiming, unload } = series;
  const limits = { durationSeconds, shotsPerParticipant };
  const startTiming = series.startTiming ?? { mode: 'AFTER_PREVIOUS', delaySeconds: 5 };
  return [
    withEffect(step(prefix, `load-${suffix}`, 'CRO', 'COMMAND', loadText, reference, loadTiming), {
      type: 'LOAD',
      purpose: 'MATCH',
      participantSelection: 'ALL_ACTIVE',
      target,
    }),
    withEffect(step(prefix, `start-${suffix}`, 'CRO', 'COMMAND', 'START', reference, startTiming), {
      type: 'OPEN_FIRING',
      purpose: 'MATCH',
      participantSelection: 'ALL_ACTIVE',
      ...limits,
      target,
    }),
    withEffect(
      step(prefix, `stop-${suffix}`, 'CRO', 'COMMAND', unload ? 'STOP ... UNLOAD' : 'STOP', reference, {
        mode: 'TIME_OR_ALL_SHOTS',
        ...limits,
      }),
      { type: 'CLOSE_FIRING', purpose: 'MATCH', target },
    ),
  ];
}
