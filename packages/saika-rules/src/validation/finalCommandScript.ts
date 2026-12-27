// SPDX-License-Identifier: Apache-2.0
import type {
  FinalCommandScriptCapability,
  RuleCommandActor,
  RuleCommandEffect,
  RuleCommandStepKind,
  RuleCommandStepTiming,
} from '../RulePackDefinition';

const actors = { OFFICIAL: true, CRO: true, ANNOUNCER: true } satisfies Record<RuleCommandActor, true>;
const kinds = { CHECK: true, COMMAND: true, ANNOUNCEMENT: true, DECLARATION: true } satisfies Record<
  RuleCommandStepKind,
  true
>;
const modes = {
  SCHEDULED_START_OFFSET: true,
  AFTER_PREVIOUS: true,
  TIME_OR_ALL_SHOTS: true,
  MANUAL: true,
} satisfies Record<RuleCommandStepTiming['mode'], true>;
const types = {
  NONE: true,
  LOAD: true,
  OPEN_FIRING: true,
  RUN_TIMED_TARGET: true,
  CLOSE_FIRING: true,
  CHECKPOINT: true,
  DECLARE_RESULTS: true,
} satisfies Record<RuleCommandEffect['type'], true>;

/** Report unsupported operations from the entire incoming script before accepting its registration. */
export function assertSupportedFinalCommandScript(script: FinalCommandScriptCapability): void {
  const problems: string[] = [];
  for (const branch of ['main', 'shootOff'] as const) {
    const steps = script?.[branch];
    if (!Array.isArray(steps)) {
      problems.push(`${branch} (expected a step list)`);
      continue;
    }
    steps.forEach((step, index) => {
      const check = (field: string, value: unknown, allowed: object) => {
        if (typeof value === 'string' && Object.hasOwn(allowed, value)) return;
        const received = typeof value === 'string' ? JSON.stringify(value.slice(0, 120)) : 'missing or invalid';
        problems.push(`${branch}.${index}.${field} = ${received}`);
      };
      check('actor', step?.actor, actors);
      check('kind', step?.kind, kinds);
      check('timing.mode', step?.timing?.mode, modes);
      check('effect.type', step?.effect?.type, types);
    });
  }
  if (problems.length) throw new Error(`Unsupported Final script: ${problems.join('; ')}`);
}
