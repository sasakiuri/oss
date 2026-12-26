// SPDX-License-Identifier: Apache-2.0
import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useRef, useState } from 'react';

import { useOperatorChange } from '@/renderer/presentation/hooks/useOperatorChange';
import { adjudicationCasesService, receiptDeskService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { RosterCaseReview } from '@/shared/ipc/contracts/receiptDesk.contract';

import { useDeskExpiry } from '../shared/desk/useDeskSession';

/** The central case to compare with the local case, as the operator entered it. */
export interface RosterCaseQuery {
  readonly centralCaseId: string;
  readonly evidenceEntryId: string | null;
}

/**
 * Owns the filed roster review of one local case: the eligibility receipt read with the operator's desk connection
 * (dropped when it expires or the operator changes, also while it is in flight), the export of the filed roster
 * request and the filing of an approved roster. One busy flag and one error cover every command.
 */
export function useFiledRosterReview(caseId: string) {
  const { busy: saving, error, setError, run: perform } = useAsyncAction();
  const [digest, setDigest] = useState('');
  const [filedRevision, setFiledRevision] = useState('');
  const [review, setReview] = useState<{ record: RosterCaseReview; expiresAt: string } | null>(null);
  useDeskExpiry(review?.expiresAt, () => setReview(null));
  // The review was read with the operator's desk connection; a review still in flight is dropped too.
  const operatorEpoch = useRef(0);
  useOperatorChange(() => {
    operatorEpoch.current += 1;
    setReview(null);
  });

  async function compare({ centralCaseId, evidenceEntryId }: RosterCaseQuery) {
    await perform(async () => {
      setReview(null);
      setFiledRevision('');
      const epoch = operatorEpoch.current;
      const { context, expiresAt } = unwrap(await receiptDeskService.connect());
      const record = unwrap(
        await receiptDeskService.reviewRosterCase({ context, localCaseId: caseId, centralCaseId, evidenceEntryId }),
      );
      if (epoch === operatorEpoch.current && Date.parse(expiresAt) > Date.now()) setReview({ record, expiresAt });
    }, 'Could not verify the eligibility receipt');
  }

  async function fileApprovedRoster() {
    if (!review) return;
    await perform(async () => {
      const { context } = unwrap(await receiptDeskService.connect());
      const ruling = unwrap(
        await receiptDeskService.fileApprovedRoster({
          context,
          localCaseId: caseId,
          centralCaseId: review.record.caseId,
          evidenceEntryId: review.record.evidenceEntryId,
        }),
      );
      setFiledRevision(ruling.resultingRevision);
    }, 'Could not file an approved roster');
  }

  async function exportRequest() {
    await perform(async () => {
      setDigest('');
      const file = unwrap(await adjudicationCasesService.exportRosterRequest({ caseId }));
      if (file.status === 'COMPLETED') setDigest(file.digest);
    }, 'Could not export the filed roster request');
  }

  /** Drops the receipt and the error when the operator edits the comparison. */
  function discardReview() {
    setReview(null);
    setError(null);
  }

  return {
    saving,
    digest,
    filedRevision,
    error: error ?? '',
    review,
    commands: { compare, fileApprovedRoster, exportRequest, discardReview },
  };
}
