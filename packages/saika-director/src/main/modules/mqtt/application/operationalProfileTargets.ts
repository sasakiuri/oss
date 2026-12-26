// SPDX-License-Identifier: Apache-2.0
import type { DirectorOperationalSettingId, OperationalSettingTarget } from '@/main/modules/operational-profiles';
import type { OperationalMode } from '@/shared/ipc/contracts/operationalSettings.schema';

import { ClockQualityPolicy, type ClockQualityPolicyOptions } from '../domain/ClockQualityPolicy';
import type { TimedTargetReadinessSettings } from '../domain/TimedTargetReadinessPolicy';

type TimedTargetReadinessKey = keyof TimedTargetReadinessSettings;

/** The Director-wide policy settings these targets read and write. */
export interface OperationalPolicyConfig {
  get(key: 'timingEvidence.mode'): OperationalMode;
  set(
    key: 'timingEvidence.mode' | 'clockQuality.mode' | `timedTargetReadiness.${TimedTargetReadinessKey}`,
    mode: OperationalMode,
  ): void;
}

export interface OperationalProfileTargetsDependencies {
  /** Targets composed outside this module, listed first in the order given. */
  readonly composedTargets: readonly OperationalSettingTarget[];
  readonly config: OperationalPolicyConfig;
  readonly readClockQualitySettings: () => ClockQualityPolicyOptions & { readonly mode: OperationalMode };
  readonly applyClockQualityPolicy: (policy: ClockQualityPolicy) => void;
  readonly readTimedTargetReadinessSettings: () => TimedTargetReadinessSettings;
  /** True while any competition is between its first start and MATCH completion. */
  readonly hasActiveCompetition: () => boolean;
}

const timedTargetPolicies = [
  ['windowEnforcement', 'Lane firing-window enforcement'],
  ['boundedShotTiming', 'Lane measured shot timing'],
  ['physicalSignals', 'Integrated target signals'],
] as const satisfies readonly (readonly [TimedTargetReadinessKey, string])[];

/**
 * Lists every setting an operational profile can change. Director-scope settings are shared by all
 * competitions, so they refuse changes while another competition is running.
 */
export function createOperationalProfileTargets(
  deps: OperationalProfileTargetsDependencies,
): OperationalSettingTarget[] {
  const assertNoActiveCompetition = (message: string): void => {
    if (deps.hasActiveCompetition()) throw new Error(message);
  };
  return [
    ...deps.composedTargets.map((target) => ({
      ...target,
      write: (competitionId: string, mode: OperationalMode) => {
        if (target.scope === 'DIRECTOR')
          assertNoActiveCompetition('Finish active competitions before changing a shared Director policy');
        return target.write(competitionId, mode);
      },
    })),
    {
      id: 'timing-evidence' satisfies DirectorOperationalSettingId,
      label: 'Lane measurement evidence, expiry and installation match',
      scope: 'DIRECTOR',
      read: () => ({
        mode: deps.config.get('timingEvidence.mode'),
        context: 'Applies before timed commands on every selected Lane.',
      }),
      write: (_competitionId, mode) => {
        assertNoActiveCompetition('Finish active competitions before changing shared timing evidence policy');
        deps.config.set('timingEvidence.mode', mode);
      },
    },
    {
      id: 'clock' satisfies DirectorOperationalSettingId,
      label: 'Clock quality',
      scope: 'DIRECTOR',
      read: () => ({
        mode: deps.readClockQualitySettings().mode,
        context: JSON.stringify(deps.readClockQualitySettings()),
      }),
      write: (_competitionId, mode) => {
        assertNoActiveCompetition('Finish active competitions before changing the shared clock policy');
        const policy = new ClockQualityPolicy({ ...deps.readClockQualitySettings(), mode });
        deps.config.set('clockQuality.mode', mode);
        deps.applyClockQualityPolicy(policy);
      },
    },
    ...timedTargetPolicies.map(([key, label]): OperationalSettingTarget => ({
      id: `timed-target-${key}` satisfies DirectorOperationalSettingId,
      label,
      scope: 'DIRECTOR',
      read: () => ({
        mode: deps.readTimedTargetReadinessSettings()[key],
        context: 'Applies before timed target firing on every selected Lane.',
      }),
      write: (_competitionId, mode) => {
        assertNoActiveCompetition('Finish active competitions before changing a shared timed target policy');
        deps.config.set(`timedTargetReadiness.${key}`, mode);
      },
    })),
  ];
}
