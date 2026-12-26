// SPDX-License-Identifier: Apache-2.0
import type { ReceiptHistoryEntry } from '@/shared/ipc/contracts/receiptDesk.contract';
import { displayTime } from '../shared/desk/receiptEvidence';

export function ReceiptHistoryItem({ entry }: { entry: ReceiptHistoryEntry }) {
  const { revision, record } = entry;
  const external = record.operation === 'RecordExternalDecisionEvidence';
  const time = external ? record.claimedDecisionTime : record.received;
  const occurred = displayTime(time.occurredAt, time.occurredSource) ?? 'Unknown';
  const recorded = displayTime(time.recordedAt, time.recordedSource);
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
          <p>Reported decision time {occurred}</p>
          <p>
            Time evidence {record.claimedDecisionTime.basis} · Recorded {recorded}
          </p>
          {record.claimedDecisionTime.uncertaintyMs !== null && (
            <p>Time uncertainty {record.claimedDecisionTime.uncertaintyMs} ms</p>
          )}
          <p>Source document {record.documentDigest}</p>
        </div>
      ) : (
        <>
          <p className="text-xs">Party {record.partyId}</p>
          <p className="text-xs">Received {occurred}</p>
          <details className="break-all text-xs">
            <summary>Receipt time evidence</summary>
            <p>
              Basis {record.received.basis} · Recorded {recorded}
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
          {record.submissionKind === 'RESPONSE' && record.hearing && (
            <section aria-label="Party hearing record" className="break-all text-xs">
              <p>
                Hearing · {record.hearing.mode} · {record.hearing.heldAt}
              </p>
              <p>
                Procedure · {record.hearing.ruleRef.edition} · {record.hearing.ruleRef.clause}
              </p>
              <p>Information disclosed · {record.hearing.informationDisclosed}</p>
              <p>Opportunity to respond · {record.hearing.opportunityGiven}</p>
              <p>Party response · {record.hearing.disposition.replaceAll('_', ' ')}</p>
              {record.hearing.accessRefusals.map((refusal, index) => (
                <p key={index}>
                  Access refused · {refusal.material} · {refusal.reason} · Authorized by {refusal.authorizedByPersonId}{' '}
                  under {refusal.ruleRef.edition} {refusal.ruleRef.clause}
                </p>
              ))}
            </section>
          )}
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
