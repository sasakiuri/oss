// SPDX-License-Identifier: Apache-2.0
import { caseKindLabels } from './caseKindLabels';
import type { DeskReceipt } from '@/shared/ipc/contracts/receiptDesk.contract';
import { WithdrawalDetails } from './WithdrawalDetails';
import { displayTime } from './receiptEvidence';

const decisionClosureLabels = {
  RESOLVED: 'Closed after manual reconciliation',
  WITHDRAWAL_ACCEPTED: 'Closed after withdrawal was accepted',
  INADMISSIBLE: 'Appeal closed as inadmissible',
};

export function ReceiptDetails({ record }: { record: DeskReceipt }) {
  const { scope, representation } = record;
  const facts = [
    ['Case ID', record.caseId],
    ['Original receipt number', record.sourceReceiptNumber],
    ['Reporter', record.reporterDescription],
    ['Reporter ID', record.reportedByRef],
    ['Representative relationship', representation?.relationship],
    ['Representative ID', representation?.representativeRef],
    ['Original receiver', record.receivedByPersonId],
    ['Entry account', record.enteredByPrincipalId],
    ['Entry clerk (person)', record.enteredByPersonId],
    ['Language', record.language],
    ['Original medium', record.medium],
    ['Requested remedy', record.requestedRelief],
    ['Incident time', displayTime(record.incidentTime?.occurredAt, record.incidentTime?.occurredSource)],
    ['Reported at', displayTime(record.reportedTime?.occurredAt, record.reportedTime?.occurredSource)],
    ['Received at', displayTime(record.received.occurredAt, record.received.occurredSource)],
    ['Entered at', record.enteredAt],
    ['Synchronized at', displayTime(record.synchronizedAt, record.synchronizedSource)],
    ['Scope', scope.coverage],
    ['Meet', scope.meetId],
    ['Events', scope.eventIds.join(', ')],
    ['Rounds', scope.roundIds.join(', ')],
    ['Attempts', scope.attemptIds.join(', ')],
    ['Cells', scope.cellIds.join(', ')],
  ];
  return (
    <section className="space-y-2 border-t border-vscode-border pt-3">
      <h2 className="text-sm font-semibold">Receipt {record.receiptNumber}</h2>
      <p>
        {caseKindLabels[record.caseKind]} · {record.lifecycle} · Admissibility {record.admissibility}
      </p>
      {record.appealedDecisionId && <p>Decision under review · {record.appealedDecisionId}</p>}
      <p className="whitespace-pre-wrap">{record.facts}</p>
      {!!record.relatedCaseIds?.length && <p>Related cases · {record.relatedCaseIds.join(', ')}</p>}
      {record.referral && (
        <div className="space-y-1">
          <p>
            Referred to {record.referral.authorityName} · {record.referral.reason}
          </p>
          <details className="break-words text-xs">
            <summary>Referral record</summary>
            <p>Referral ID · {record.referral.referralId}</p>
            <p>
              Referred by {record.referral.referredByPersonId} · {record.referral.referredAt}
            </p>
          </details>
        </div>
      )}
      {record.closureRecord && 'decisionId' in record.closureRecord && (
        <div className="space-y-1" aria-label="Case resolution">
          <p>
            {decisionClosureLabels[record.closureRecord.closure]} · {record.closureRecord.reason}
          </p>
          {record.closureRecord.closure === 'WITHDRAWAL_ACCEPTED' && (
            <WithdrawalDetails withdrawal={record.closureRecord.acceptedWithdrawal} />
          )}
          <p>
            Closed by {record.closureRecord.closedByPersonId} · {record.closureRecord.closedAt}
          </p>
          <p>
            Decision {record.closureRecord.decisionId} · Revision {record.closureRecord.decisionRevision}
          </p>
          <p>Application receipts · {record.closureRecord.applicationReceiptIds.join(', ')}</p>
          <p>Service records · {record.closureRecord.noticeIds.join(', ')}</p>
        </div>
      )}
      {record.closureRecord && 'handover' in record.closureRecord && (
        <div className="space-y-1" aria-label="Case handover">
          <p>
            {record.closureRecord.closure === 'CLOSED_UNRESOLVED'
              ? 'Closed with outstanding work'
              : 'Closed after referral'}{' '}
            · {record.closureRecord.reason}
          </p>
          <p>Responsible person · {record.closureRecord.handover.responsiblePersonId}</p>
          <p>Next action · {record.closureRecord.handover.nextAction}</p>
          {record.closureRecord.handover.outstandingObligations.map((item, i) => (
            <p key={i}>Outstanding · {item}</p>
          ))}
          <details className="space-y-1 break-words text-xs">
            <summary>Handover evidence</summary>
            <p>
              Closed by {record.closureRecord.closedByPersonId} · {record.closureRecord.closedAt}
            </p>
            {[
              { label: 'Acceptance evidence', refs: record.closureRecord.handover.acceptanceEvidence },
              { label: 'Notification evidence', refs: record.closureRecord.handover.notificationEvidence },
            ].map(({ label, refs }) => (
              <div key={label}>
                <p>{label}</p>
                <ul aria-label={label} className="break-all">
                  {refs.map((ref, i) => (
                    <li key={i}>
                      {ref.kind} · {ref.digest}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </details>
        </div>
      )}
      <details>
        <summary>Intake details</summary>
        <dl className="mt-2 grid gap-2 sm:grid-cols-2">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-vscode-text-muted">{label}</dt>
              <dd className="break-words whitespace-pre-wrap">{value || 'Not recorded'}</dd>
            </div>
          ))}
        </dl>
        <h3 className="mt-3 text-sm font-medium">Referenced materials</h3>
        {record.evidenceRefs.length ? (
          <ul>
            {record.evidenceRefs.map((ref, index) => (
              <li className="break-all" key={index}>
                {ref.kind} · {ref.digest}
              </li>
            ))}
          </ul>
        ) : (
          <p>No materials referenced.</p>
        )}
        <details>
          <summary>Time evidence</summary>
          <pre className="overflow-x-auto whitespace-pre-wrap">
            {JSON.stringify(
              { incident: record.incidentTime, reported: record.reportedTime, received: record.received },
              null,
              2,
            )}
          </pre>
        </details>
      </details>
    </section>
  );
}
