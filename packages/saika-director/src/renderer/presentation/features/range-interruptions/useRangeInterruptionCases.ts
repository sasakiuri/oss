// SPDX-License-Identifier: Apache-2.0
import { rangeInterruptionsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { RangeInterruptionCaseDto, CaseScopePayload } from '@/shared/ipc/contracts';

import { caseScopeKey } from '../shared/cases/caseScopes';
import { useCaseWorkspace } from '../shared/cases/useCaseWorkspace';

/** Owns one scope's queries, selection, commands and mutation recovery. */
export function useRangeInterruptionCases(primaryScope?: CaseScopePayload) {
  const { cases, selectedCaseId, selectCase, selectedCase, loading, saving, error, loadCases, caseCommand } =
    useCaseWorkspace(caseScopeKey(primaryScope), {
      load: async (): Promise<readonly RangeInterruptionCaseDto[]> =>
        unwrap(
          primaryScope
            ? await rangeInterruptionsService.listByScope(primaryScope)
            : await rangeInterruptionsService.listAll(),
        ),
      casesOf: (listed) => listed,
      isDefaultCandidate: (interruption) => interruption.status !== 'CLOSED' && interruption.status !== 'VOID',
      loadFailure: 'Failed to load range interruptions',
      mutationFailure: 'Failed to update the interruption record',
    });

  const commands = {
    create: caseCommand(() => rangeInterruptionsService.create),
    appendEntry: caseCommand(() => rangeInterruptionsService.appendEntry),
    linkScope: caseCommand(() => rangeInterruptionsService.linkScope),
    recordTargetRecovery: caseCommand(() => rangeInterruptionsService.recordTargetRecovery),
    recordQualificationDecision: caseCommand(
      () => rangeInterruptionsService.recordQualificationTimedTargetRecoveryDecision,
    ),
    startQualificationRecovery: caseCommand(() => rangeInterruptionsService.startQualificationRecoveryExecution),
    cancelQualificationRecovery: caseCommand(() => rangeInterruptionsService.cancelQualificationRecoveryExecution),
    adjudicateQualificationRecovery: caseCommand(
      () => rangeInterruptionsService.adjudicateQualificationRecoveryExecution,
    ),
    applyQualificationSettlement: caseCommand(() => rangeInterruptionsService.applyQualificationRecoverySettlement),
    applyLaneCommand: caseCommand(() => rangeInterruptionsService.applyLaneCommand),
    applyRangeCommand: caseCommand(() => rangeInterruptionsService.applyRangeCommand),
  };

  return {
    cases,
    selectedCaseId,
    selectCase,
    selectedCase,
    activeHolds: cases.filter((interruption) => interruption.dataHoldActive).length,
    loading,
    saving,
    error,
    loadCases,
    commands,
  };
}
