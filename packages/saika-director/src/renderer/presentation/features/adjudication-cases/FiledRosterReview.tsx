// SPDX-License-Identifier: Apache-2.0
import type { FormEvent } from 'react';
import { paddedInputClass } from '../shared/common/formClasses';
import { Button } from '../shared/common/Button';
import { InlineError } from '../shared/common/InlineError';
import { useFiledRosterReview } from './useFiledRosterReview';

export function FiledRosterReview({ caseId }: { caseId: string }) {
  const { saving, digest, filedRevision, error, review, commands } = useFiledRosterReview(caseId);

  function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const centralCaseId = String(data.get('caseId') ?? '').trim();
    const evidenceEntryId = String(data.get('entryId') ?? '').trim() || null;
    void commands.compare({ centralCaseId, evidenceEntryId });
  }
  return (
    <div className="space-y-2">
      <p>Local case entries record notes and referrals. The roster requires a separate ruling.</p>
      <p>Original receipt number · {caseId}</p>
      <Button size="sm" variant="secondary" disabled={saving} onClick={() => void commands.exportRequest()}>
        Export filed roster request
      </Button>
      {digest && (
        <p role="status" className="break-all">
          Exported document · {digest}
        </p>
      )}
      <form
        aria-label="Check eligibility receipt"
        className="space-y-2"
        onSubmit={compare}
        onChange={commands.discardReview}
      >
        <label className="block">
          Eligibility case ID
          <input name="caseId" className={paddedInputClass} required disabled={saving} />
        </label>
        <label className="block">
          Evidence entry ID (if attached after intake)
          <input name="entryId" className={paddedInputClass} disabled={saving} />
        </label>
        <Button size="sm" type="submit" variant="secondary" disabled={saving}>
          Check eligibility receipt
        </Button>
      </form>
      {review && (
        <div role="status" className="space-y-1 break-all">
          <p>
            Receipt {review.record.receiptNumber} · revision {review.record.caseRevision} · {review.record.lifecycle} ·{' '}
            {review.record.admissibility}
          </p>
          <p>Document digest matches · {review.record.documentDigest}</p>
          <p>Checked · {new Date(review.record.checkedAt).toLocaleString()}</p>
          {review.record.decisionHeadId && <p>Current decision ID · {review.record.decisionHeadId}</p>}
          {review.record.decisionHeadId &&
            (filedRevision ? (
              <p>Roster revision {filedRevision} filed for future requests.</p>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                disabled={saving}
                onClick={() => void commands.fileApprovedRoster()}
              >
                File approved roster for future requests
              </Button>
            ))}
          {review.record.closureRecord && (
            <p>
              Recorded disposition · {review.record.closureRecord.closure} · {review.record.closureRecord.reason}
            </p>
          )}
        </div>
      )}
      {error && <InlineError role="alert">{error}</InlineError>}
    </div>
  );
}
