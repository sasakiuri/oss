// SPDX-License-Identifier: Apache-2.0
import type { QualificationRecoveryExecutionDto, RangeInterruptionCaseDto } from '@/shared/ipc/contracts';
import { retryableRecoveryStart } from '@/shared/rangeInterruptionLifecycle';

import { activeRecoveryFiring } from './interruptionRecoveryState';

/** Only the latest decision authorizes firing. Earlier runs remain in the panel's recorded history. */
export function qualificationFiringControls(interruption: RangeInterruptionCaseDto, competitionId?: string) {
  const decision = interruption.qualificationTimedTargetRecoveryDecisions.at(-1);
  if (!decision) return null;

  const { extraSightingSeriesShots, seriesRecovery } = decision.authorizedRecovery;
  const showSighting = extraSightingSeriesShots > 0;
  const showSeries = seriesRecovery.treatment !== 'KEEP_RECORDED_SERIES' && seriesRecovery.shotsToFire > 0;
  if (!showSighting && !showSeries) return null;

  const operationAvailable = Boolean(competitionId && interruption.status === 'ENDED');
  const runs = interruption.qualificationRecoveryExecutions.filter((run) => run.decisionId === decision.id);

  function phaseControls(phase: QualificationRecoveryExecutionDto['phase']) {
    const execution = runs.find((run) => run.phase === phase) ?? null;
    // A pending start may be retried in its own phase but prevents the other phase from starting.
    const anotherPhaseActive = runs.some((run) => run.phase !== phase && activeRecoveryFiring(run.status));
    return {
      execution,
      startPhase: !execution || retryableRecoveryStart(execution.status) ? phase : null,
      startDisabled: !operationAvailable || anotherPhaseActive,
    };
  }

  return {
    decision,
    operationAvailable,
    sighting: showSighting ? phaseControls('EXTRA_SIGHTING') : null,
    series: showSeries ? phaseControls('SERIES_RECOVERY') : null,
  };
}
