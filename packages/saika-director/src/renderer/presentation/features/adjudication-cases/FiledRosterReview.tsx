// SPDX-License-Identifier: MIT
import { useRef, useState, type FormEvent } from 'react';
import type { RosterCaseReview } from '@/shared/ipc/contracts/receiptDesk.contract';
import { paddedInputClass } from '../shared/common/formClasses';
import { useOperatorChange } from '@/renderer/presentation/hooks/useOperatorChange';
import { adjudicationCasesService, receiptDeskService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import { Button } from '../shared/common/Button';
import { InlineError } from '../shared/common/InlineError';
import { useDeskExpiry } from '../shared/desk/useDeskSession';

export function FiledRosterReview({ caseId }: { caseId: string }) {
  const [saving, setSaving] = useState(false);
  const [digest, setDigest] = useState('');
  const [filedRevision, setFiledRevision] = useState('');
  const [error, setError] = useState('');
  const [review, setReview] = useState<{ record: RosterCaseReview; expiresAt: string } | null>(null);
  useDeskExpiry(review?.expiresAt, () => setReview(null));
  // The review was read with the operator's desk connection; a review still in flight is dropped too.
  const operatorEpoch = useRef(0);
  useOperatorChange(() => {
    operatorEpoch.current += 1;
    setReview(null);
  });

  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const centralCaseId = String(data.get('caseId') ?? '').trim();
    const evidenceEntryId = String(data.get('entryId') ?? '').trim() || null;
    setSaving(true);
    setReview(null);
    setFiledRevision('');
    setError('');
    const epoch = operatorEpoch.current;
    try {
      const { context, expiresAt } = unwrap(await receiptDeskService.connect());
      const record = unwrap(
        await receiptDeskService.reviewRosterCase({ context, localCaseId: caseId, centralCaseId, evidenceEntryId }),
      );
      if (epoch === operatorEpoch.current && Date.parse(expiresAt) > Date.now()) setReview({ record, expiresAt });
    } catch (cause) {
      setError(errorMessage(cause, 'Could not verify the eligibility receipt'));
    } finally {
      setSaving(false);
    }
  }

  async function fileApprovedRoster() {
    if (!review) return;
    setSaving(true);
    setError('');
    try {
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
    } catch (cause) {
      setError(errorMessage(cause, 'Could not file an approved roster'));
    } finally {
      setSaving(false);
    }
  }

  async function exportRequest() {
    setSaving(true);
    setError('');
    setDigest('');
    try {
      const file = unwrap(await adjudicationCasesService.exportRosterRequest({ caseId }));
      if (file.status === 'COMPLETED') setDigest(file.digest);
    } catch (cause) {
      setError(errorMessage(cause, 'Could not export the filed roster request'));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-2">
      <p>Local case entries record notes and referrals. The roster requires a separate ruling.</p>
      <p>Original receipt number · {caseId}</p>
      <Button size="sm" variant="secondary" disabled={saving} onClick={() => void exportRequest()}>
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
        onChange={() => {
          setReview(null);
          setError('');
        }}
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
              <Button size="sm" variant="secondary" disabled={saving} onClick={() => void fileApprovedRoster()}>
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
