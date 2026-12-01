// SPDX-License-Identifier: MIT
import type { ReceiptHistoryEntry } from '@/shared/ipc/contracts/receiptDesk.contract';

export function ReceiptHistoryItem({ entry }: { entry: ReceiptHistoryEntry }) {
  const { revision, record } = entry;
  const external = record.operation === 'RecordExternalDecisionEvidence';
  return (
    <li className="border-l-2 border-vscode-border pl-3">
      <p className="text-sm font-medium">
        {revision} ·{' '}
        {external
          ? 'External decision evidence · Unverified'
          : record.submissionKind.replaceAll('_', ' ') + ' · Pending review'}
      </p>
      <p className="whitespace-pre-wrap">{external ? record.summary : record.text}</p>
      {external ? (
        <div className="break-all text-xs">
          <p>Reported decision makers {record.claimedDeciders.join(', ')}</p>
          <p>Reported decision time {record.claimedDecisionTime.occurredAt ?? 'Unknown'}</p>
          <p>
            Time evidence {record.claimedDecisionTime.basis} · Recorded {record.claimedDecisionTime.recordedAt}
          </p>
          {record.claimedDecisionTime.uncertaintyMs !== null && (
            <p>Time uncertainty {record.claimedDecisionTime.uncertaintyMs} ms</p>
          )}
          <p>Source document {record.documentDigest}</p>
        </div>
      ) : (
        <>
          <p className="text-xs">Party {record.partyId}</p>
          {record.received.occurredAt && <p className="text-xs">Received {record.received.occurredAt}</p>}
          <details className="break-all text-xs">
            <summary>Receipt time evidence</summary>
            <p>
              Basis {record.received.basis} · Recorded {record.received.recordedAt}
            </p>
            <p>
              Time uncertainty{' '}
              {record.received.uncertaintyMs === null ? 'Unknown' : record.received.uncertaintyMs + ' ms'}
            </p>
            {record.received.evidenceRefs.map((ref, i) => (
              <p key={i}>
                {ref.kind} · {ref.digest}
              </p>
            ))}
          </details>
          {record.submissionKind === 'TRANSLATION' && (
            <p className="break-all text-xs">
              {record.translation.sourceLanguage} to {record.translation.targetLanguage} · Translator{' '}
              {record.translation.translatorPersonId} · Translation revision {record.translation.translationRevision} ·{' '}
              {record.translation.confirmation} · Original {record.translation.originalDigest}
            </p>
          )}
        </>
      )}
      {(external ? record.claimedDecisionTime.evidenceRefs : record.evidenceRefs).map((ref, i) => (
        <p key={i} className="break-all text-xs">
          {ref.kind} · {ref.digest}
        </p>
      ))}
      <p className="text-xs">Entered {record.enteredAt}</p>
      <p className="break-all text-xs">
        Entry {record.entryId} · Record digest {entry.recordDigest}
      </p>
      <p className="break-all text-xs">
        Entry account {record.recordedByPrincipalId} · Entry clerk (person){' '}
        {record.recordedByPersonId ?? 'Not recorded'}
      </p>
    </li>
  );
}
