import { useCallback, useEffect, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { estChampionshipInspectionsService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { EstChampionshipInspectionAssessmentDto } from '@/shared/ipc/contracts';

import { parseListItems } from '../shared/common/parseListItems';

/** The author and test method of a new inspection plan. */
export interface InspectionPlanDraft {
  readonly createdBy: string;
  readonly methodStatement: string;
}

/** The officials, statement and optional evidence reference of a recorded or revoked inspection. */
export interface InspectionSignature {
  readonly statement: string;
  readonly evidenceReference: string;
  readonly performedBy: string;
  readonly technicalDelegateName: string;
}

/**
 * Owns the championship EST inspection of one championship: the assessment, read when the panel opens and on `load`,
 * the target list of the plan draft (a read fills it from the stored plan), and the commands that create a plan and
 * record or revoke an inspection. A read clears the error when it starts and shows its failure; a command stores the
 * assessment it returns.
 */
export function useEstChampionshipInspection(championshipId: string) {
  const [assessment, setAssessment] = useState<EstChampionshipInspectionAssessmentDto | null>(null);
  const [targetText, setTargetText] = useState('');
  const { busy, error, setError, run } = useAsyncAction();

  const load = useCallback(async () => {
    setError(null);
    try {
      const assessment = unwrap(await estChampionshipInspectionsService.get({ championshipId }));
      setAssessment(assessment);
      if (assessment.plan) setTargetText(assessment.plan.targetIdentifiers.join('\n'));
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, [championshipId]);

  useEffect(() => {
    void load();
  }, [load]);

  const createPlan = async ({ createdBy, methodStatement }: InspectionPlanDraft) => {
    const targetIdentifiers = parseListItems(targetText);
    if (targetIdentifiers.length === 0 || !createdBy.trim() || !methodStatement.trim()) return;
    await run(async () => {
      const response = await estChampionshipInspectionsService.createPlan({
        championshipId,
        targetIdentifiers,
        methodStatement: methodStatement.trim(),
        createdBy: createdBy.trim(),
      });
      setAssessment(unwrap(response));
    });
  };

  const record = async (
    targetIdentifier: string,
    outcome: 'PASSED' | 'FAILED',
    { statement, evidenceReference, performedBy, technicalDelegateName }: InspectionSignature,
  ) => {
    if (!assessment?.plan) return;
    await run(async () => {
      const response = await estChampionshipInspectionsService.record({
        planId: assessment.plan!.id,
        targetIdentifiers: [targetIdentifier],
        outcome,
        statement: statement.trim(),
        ...(evidenceReference.trim() ? { evidenceReference: evidenceReference.trim() } : {}),
        performedBy: performedBy.trim(),
        technicalDelegateName: technicalDelegateName.trim(),
        inspectedAt: new Date().toISOString(),
      });
      setAssessment(unwrap(response));
    });
  };

  const revoke = async (
    entryId: string,
    { statement, performedBy, technicalDelegateName }: Omit<InspectionSignature, 'evidenceReference'>,
  ) => {
    if (!assessment?.plan) return;
    await run(async () => {
      const response = await estChampionshipInspectionsService.revoke({
        planId: assessment.plan!.id,
        entryId,
        statement: statement.trim(),
        performedBy: performedBy.trim(),
        technicalDelegateName: technicalDelegateName.trim(),
      });
      setAssessment(unwrap(response));
    });
  };

  return { assessment, targetText, setTargetText, busy, error, load, createPlan, record, revoke };
}
