// SPDX-License-Identifier: MIT
import { useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { ballotDeskService } from '@/renderer/services';
import { unwrap, unwrapData } from '@/renderer/services/serviceError';
import type { BallotSession } from '@/shared/ipc/contracts/ballotDesk.contract';
import type { ProcedureView } from '@/shared/ipc/contracts/caseProcedure.schema';

import { downloadFile } from '../shared/common/downloadFile';
import { deskCommandIdentity } from '../shared/desk/deskCommand';
import { useCursorPages } from '../shared/desk/useCursorPages';
import {
  readProcedureAction,
  referralCopy,
  type ProcedureFields,
  type ProcedureOperation,
  type ProcedureReview,
} from './procedureActions';

/**
 * The case procedures of the ballot desk: the assigned cases, the shown case, the chosen operation and its review.
 * Requests run one at a time and share one error; a failure shows its message, or that the case desk is unavailable.
 * The assigned cases stay unlisted until the official first opens them.
 */
export function useCaseProcedures(session: BallotSession) {
  const cases = useCursorPages<string>((caseId) => caseId);
  const [record, setRecord] = useState<ProcedureView | null>(null);
  const [operation, setOperation] = useState<ProcedureOperation | null>(null);
  const [review, setReview] = useState<ProcedureReview | null>(null);
  const { busy, error, setError, run } = useAsyncAction({ exclusive: true, failure: 'The case desk is unavailable.' });

  async function list(after: string | null) {
    const result = unwrap(await ballotDeskService.cases({ context: session.context, after }));
    if (after) cases.showMore(result);
    else cases.showFirst(result);
  }

  async function select(caseId: string) {
    setRecord(null);
    setOperation(null);
    setReview(null);
    setRecord(unwrap(await ballotDeskService.procedure({ context: session.context, caseId })));
  }

  async function saveReferral(shown: ProcedureView) {
    const current = unwrap(await ballotDeskService.procedure({ context: session.context, caseId: shown.caseId }));
    const copy = referralCopy(shown, current);
    if (!copy) {
      setRecord(current);
      throw new Error('The referral has changed or its evidence list is unavailable. Review the case again.');
    }
    downloadFile(
      `referral-${copy.referralId}.json`,
      new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' }),
    );
  }

  async function openNotice(caseId: string, noticeId: string) {
    try {
      setRecord(unwrap(await ballotDeskService.procedure({ context: session.context, caseId, noticeId })));
    } catch (error) {
      setRecord(null);
      setReview(null);
      setOperation(null);
      throw error;
    }
  }

  async function prepareReview(current: ProcedureView, chosen: ProcedureOperation, fields: ProcedureFields) {
    const action = readProcedureAction(current, chosen, fields);
    const linked: ProcedureView[] = [];
    if (action.operation === 'LinkCases') {
      for (const caseId of action.payload.caseIds) {
        linked.push(
          caseId === current.caseId
            ? current
            : unwrap(await ballotDeskService.procedure({ context: session.context, caseId })),
        );
      }
    }
    setReview({
      context: session.context,
      request: {
        ...deskCommandIdentity(),
        targetId: current.caseId,
        action,
      },
      cases: linked,
    });
  }

  return {
    cases: { items: cases.items, next: cases.next },
    record,
    operation,
    review,
    busy,
    error,
    /** Forgets the shown case and lists the first page of assigned cases. */
    refreshCases: () =>
      run(async () => {
        setRecord(null);
        setReview(null);
        setOperation(null);
        cases.update(() => []);
        await list(null);
      }),
    moreCases: () => run(() => list(cases.next)),
    /** Shows the case, also to reload it; the operation and its review are forgotten. */
    openCase: (caseId: string) => run(() => select(caseId)),
    /** Saves the referral record after checking that the case still has the shown referral. */
    saveReferral: (shown: ProcedureView) => run(() => saveReferral(shown)),
    /** Shows the case with a decision notice; a failure forgets the case. */
    openNotice: (caseId: string, noticeId: string) => run(() => openNotice(caseId, noticeId)),
    chooseOperation: (chosen: ProcedureOperation) => {
      setOperation(chosen);
      setError(null);
    },
    /** Checks the entered operation and reads the cases it links, for the official to review. */
    prepareReview: (current: ProcedureView, chosen: ProcedureOperation, fields: ProcedureFields) =>
      run(() => prepareReview(current, chosen, fields)),
    /** Sends the reviewed operation and shows the case it acknowledges. */
    confirm: (reviewed: ProcedureReview) =>
      run(async () => {
        const result = unwrapData(
          await ballotDeskService.recordProcedure({ context: reviewed.context, request: reviewed.request }),
          'The case acknowledgement is missing.',
        );
        await select(result);
      }),
    cancelReview: () => setReview(null),
  };
}
