// SPDX-License-Identifier: Apache-2.0
import type { ProcedureView } from '@/shared/ipc/contracts/caseProcedure.schema';

import { Button } from '../shared/common/Button';
import { procedureActionName, type ProcedureReview } from './procedureActions';

/** The checked operation with the records desk, the receipt and what it changes, for confirmation. */
export function ProcedureReviewPanel({
  review,
  record,
  onConfirm,
  onCancel,
}: {
  review: ProcedureReview;
  record: ProcedureView;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { action } = review.request;
  return (
    <div className="space-y-2">
      <h3 className="font-semibold">Review {procedureActionName(record, action.operation).toLowerCase()}</h3>
      <section aria-label="Reviewed records desk">
        <p>Records desk · {review.context.origin}</p>
        {review.context.profileId && <p>Profile · {review.context.profileId}</p>}
        <p>Meet · {review.context.meetId}</p>
        <p>Receipt · {record.receiptNumber}</p>
      </section>
      {action.operation === 'LinkCases' && (
        <section aria-label="Cases to link" className="space-y-2">
          <p>
            {action.payload.relation.replaceAll('_', ' ')} · {action.payload.reason}
          </p>
          <ul className="space-y-2">
            {review.cases.map((target) => (
              <li key={target.caseId}>
                <p>
                  Receipt {target.receiptNumber}
                  {target.sourceReceiptNumber && ` · ${target.sourceReceiptNumber}`}
                </p>
                <p>{target.reporterDescription ?? target.reportedByRef ?? 'Reporter not recorded'}</p>
                <p className="whitespace-pre-wrap">{target.facts}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {action.operation === 'RouteCase' && (
        <div>
          <p>Procedure · {action.payload.policyId}</p>
          <p>Admissibility · {action.payload.admissibility}</p>
          <p>Reason · {action.payload.routeReason}</p>
        </div>
      )}
      {action.operation === 'CloseProcedureCase' && !('handover' in action.payload) && (
        <div>
          <p>Decision {action.payload.decisionId}</p>
          <p>Service records · {action.payload.noticeIds.join(', ')}</p>
          <p>Closure reason · {action.payload.reason}</p>
        </div>
      )}
      {action.operation === 'CloseProcedureCase' && record.referral && (
        <p>
          Transfer to {record.referral.authorityName} · Referral {record.referral.referralId}
        </p>
      )}
      <Button onClick={onConfirm}>Confirm operation</Button>
      <Button variant="secondary" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
