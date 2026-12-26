// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import {
  partyPayload,
  submissionKinds,
  type DeskReceipt,
  type DeskSession,
  type PartyCommand,
} from '@/shared/ipc/contracts/receiptDesk.contract';
import { Button } from '../shared/common/Button';
import { Field } from '../shared/common/Field';
import { InlineError } from '../shared/common/InlineError';
import { blockInputClass } from '../shared/common/formClasses';
import { ReceiptHistoryItem } from './ReceiptHistoryItem';
import { readEvidenceRefs, readTimeEvidence } from '../shared/desk/receiptEvidence';
import { SourceTimeInput, SourceZoneField, TimeEvidenceFields } from './TimeEvidenceFields';
import { usePartySubmissions } from './usePartySubmissions';

export function PartySubmissions({ session, receipt }: { session: DeskSession; receipt: DeskReceipt }) {
  const { context } = session;
  const { caseId, caseRevision } = receipt;
  const { revision, entries, pending, failure, error, notice, busy, formKey, kind, setKind, commands } =
    usePartySubmissions(context, caseId, caseRevision);
  const [sourceZone, setSourceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

  function readSubmission(element: HTMLFormElement): PartyCommand['payload'] {
    const data = new FormData(element),
      field = (key: string) => String(data.get(key) ?? '');
    const translation =
      kind === 'TRANSLATION'
        ? {
            translation: {
              originalDigest: field('originalDigest'),
              sourceLanguage: field('sourceLanguage'),
              targetLanguage: field('targetLanguage'),
              translatorPersonId: field('translator'),
              translationRevision: field('translationRevision'),
              confirmation: field('confirmation'),
            },
          }
        : {};
    const payload = partyPayload.safeParse({
      caseId,
      expectedCaseRevision: revision,
      partyId: field('partyId'),
      submissionKind: kind,
      text: field('text'),
      evidenceRefs: readEvidenceRefs(field('evidence')),
      received: readTimeEvidence(data, 'receivedAt', new Date().toISOString(), true),
      ...translation,
    });
    if (!payload.success)
      throw new Error('Check the submission field ' + payload.error.issues[0]?.path.join('.') + '.');
    return payload.data;
  }
  const needsReview = pending !== null && failure !== null;
  const canConfirm =
    needsReview &&
    !entries.next &&
    !error &&
    (failure === 'EXPIRED' || revision !== pending.payload.expectedCaseRevision);
  return (
    <section className="space-y-3 border-t border-vscode-border pt-4" aria-label="Case history">
      <h2 className="text-sm font-semibold">Case history</h2>
      <p className="text-sm">
        Case revision {revision}. Statements, responses and requests for withdrawal are received for review.
      </p>
      {error && <InlineError role="alert">{error}</InlineError>}
      {notice && <p role="status">{notice}</p>}
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void commands.refresh()}>
        Refresh case history
      </Button>
      <ol className="space-y-2">
        {entries.items?.map((entry) => (
          <ReceiptHistoryItem key={entry.record.entryId} entry={entry} />
        ))}
      </ol>
      {!entries.items?.length && !error && !busy && <p className="text-sm">No entries on this page.</p>}
      {entries.next && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void commands.loadMore()}>
          Load more history
        </Button>
      )}
      {session.canRecordSubmission && receipt.lifecycle !== 'CLOSED' && (
        <form
          key={formKey}
          onSubmit={(e) => {
            e.preventDefault();
            const element = e.currentTarget;
            void commands.submit(() => readSubmission(element));
          }}
        >
          <fieldset disabled={busy || pending !== null} className="space-y-2">
            <legend className="text-sm font-medium">Add a party submission</legend>
            <Field label="Party ID">
              <input className={blockInputClass} name="partyId" required />
            </Field>
            <Field label="Submission kind">
              <select
                name="kind"
                className={blockInputClass}
                value={kind}
                onChange={(e) => setKind(e.target.value as typeof kind)}
              >
                {submissionKinds.map((value) => (
                  <option key={value} value={value}>
                    {value.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Submission text">
              <textarea className={blockInputClass} name="text" required maxLength={2000} />
            </Field>
            <SourceZoneField label="Submission source time zone" zone={sourceZone} onChange={setSourceZone} />
            <SourceTimeInput label="Submission received at (local time)" name="receivedAt" zone={sourceZone} />
            <details>
              <summary>Submission time evidence</summary>
              <TimeEvidenceFields zone={sourceZone} name="receivedAt" label="Submission receipt" />
            </details>
            <Field label="Submission evidence (kind and SHA-256 digest, one per line)">
              <textarea className={blockInputClass} name="evidence" rows={2} />
            </Field>
            {kind === 'TRANSLATION' && (
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    ['originalDigest', 'Original digest'],
                    ['sourceLanguage', 'Source language'],
                    ['targetLanguage', 'Target language'],
                    ['translator', 'Translator ID'],
                    ['translationRevision', 'Translation revision'],
                  ] as const
                ).map(([name, label]) => (
                  <Field key={name} label={label}>
                    <input className={blockInputClass} name={name} required />
                  </Field>
                ))}
                <Field label="Translation confirmation">
                  <select className={blockInputClass} name="confirmation">
                    <option>UNCONFIRMED</option>
                    <option>CONFIRMED</option>
                  </select>
                </Field>
              </div>
            )}
            <Button type="submit">Record submission</Button>
          </fieldset>
        </form>
      )}
      {pending && session.canRecordSubmission && (
        <div className="flex flex-wrap gap-2">
          {needsReview ? (
            <Button disabled={busy || !canConfirm} onClick={() => void commands.recordAgainstRevision(pending)}>
              Record against revision {revision}
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => void commands.retry(pending)}>
              Retry original submission
            </Button>
          )}
          {needsReview && (
            <Button variant="secondary" disabled={busy} onClick={commands.edit}>
              Edit submission
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
