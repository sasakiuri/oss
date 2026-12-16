import { targetExaminationsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { TargetExaminationCaseDto, CaseScopePayload } from '@/shared/ipc/contracts';

import { caseScopeKey } from '../shared/cases/caseScopes';
import { useCaseWorkspace } from '../shared/cases/useCaseWorkspace';

import type { TargetExaminationCommands } from './examinationTypes';

/**
 * Owns queries and commands for one workspace visit, independently of its forms. A new `refreshSignal` value reloads
 * the cases.
 */
export function useTargetExaminationCases(primaryScope?: CaseScopePayload, refreshSignal?: number) {
  const { cases, selectedCaseId, selectCase, selectedCase, loading, saving, error, loadCases, runMutation } =
    useCaseWorkspace(caseScopeKey(primaryScope), {
      load: async (): Promise<readonly TargetExaminationCaseDto[]> =>
        unwrap(
          primaryScope
            ? await targetExaminationsService.listByScope(primaryScope)
            : await targetExaminationsService.listAll(),
        ),
      casesOf: (listed) => listed,
      isDefaultCandidate: (examination) => examination.status === 'OPEN',
      loadFailure: 'Failed to load examinations',
      mutationFailure: 'Failed to update the target examination',
      refreshSignal,
    });

  const commands: TargetExaminationCommands = {
    create: (input) => runMutation(async () => unwrap(await targetExaminationsService.create(input))),
    addEvidence: (input) => runMutation(async () => unwrap(await targetExaminationsService.addEvidence(input))),
    appendEntry: (input) => runMutation(async () => unwrap(await targetExaminationsService.appendEntry(input))),
    linkScope: (input) => runMutation(async () => unwrap(await targetExaminationsService.linkScope(input))),
  };

  return {
    cases,
    selectedCaseId,
    selectCase,
    selectedCase,
    activeHolds: cases.filter((examination) => examination.evidenceHoldActive).length,
    loading,
    saving,
    error,
    loadCases,
    commands,
  };
}
