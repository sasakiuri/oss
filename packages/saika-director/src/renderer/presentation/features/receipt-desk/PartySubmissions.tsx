// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';
import { receiptDeskService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import {
  partyPayload,
  submissionKinds,
  type DeskReceipt,
  type DeskSession,
  type PartyCommand,
  type PartyHistoryEntry,
} from '@/shared/ipc/contracts/receiptDesk.contract';
import { Button } from '../shared/common/Button';
import { Field } from '../shared/common/Field';
import { InlineError } from '../shared/common/InlineError';
import { blockInputClass } from '../shared/common/formClasses';
import { readEvidenceRefs } from './receiptEvidence';

function createCommand(payload: PartyCommand['payload']): PartyCommand {
  return { commandId: crypto.randomUUID(), expiresAt: new Date(Date.now() + 60_000).toISOString(), payload };
}

export function PartySubmissions({ session, receipt }: { session: DeskSession; receipt: DeskReceipt }) {
  const { context } = session;
  const { caseId, caseRevision } = receipt;
  const [revision, setRevision] = useState(caseRevision);
  const [history, setHistory] = useState<PartyHistoryEntry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [pending, setPending] = useState<PartyCommand | null>(null);
  const [failure, setFailure] = useState<'REVISION_CHANGED' | 'EXPIRED' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true),
    working = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const [kind, setKind] = useState<PartyCommand['payload']['submissionKind']>('STATEMENT');

  useEffect(() => {
    alive.current = true;
    setRevision(caseRevision);
    let canceled = false;
    if (caseRevision !== '1') {
      working.current = true;
      setBusy(true);
      void receiptDeskService
        .history({ context, caseId, after: null })
        .then((response) => {
          if (canceled) return;
          const page = unwrap(response);
          setHistory(page.items);
          setNext(page.next);
        })
        .catch((err) => {
          if (!canceled) setError(errorMessage(err, 'Could not load case history.'));
        })
        .finally(() => {
          if (!canceled) {
            working.current = false;
            setBusy(false);
          }
        });
    }
    return () => {
      alive.current = false;
      canceled = true;
    };
  }, [caseId, caseRevision, context]);

  async function run(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      if (alive.current) {
        setError(errorMessage(err, 'Could not reach the receipt desk.'));
        setHistory([]);
        setNext(null);
      }
    } finally {
      if (alive.current) {
        working.current = false;
        setBusy(false);
      }
    }
  }
  async function refresh(after: string | null) {
    if (after) {
      const page = unwrap(await receiptDeskService.history({ context, caseId, after }));
      if (alive.current) {
        setHistory((existing) => [
          ...existing,
          ...page.items.filter((item) => !existing.some((prev) => prev.record.entryId === item.record.entryId)),
        ]);
        setNext(page.next);
      }
      return;
    }
    const [headResponse, historyResponse] = await Promise.all([
      receiptDeskService.get({ context, caseId }),
      receiptDeskService.history({ context, caseId, after: null }),
    ]);
    const head = unwrap(headResponse),
      page = unwrap(historyResponse);
    if (alive.current) {
      setRevision(head.caseRevision);
      setHistory(page.items);
      setNext(page.next);
    }
  }

  async function record(submission: PartyCommand) {
    setPending(submission);
    setFailure(null);
    setNotice(null);
    const outcome = unwrap(await receiptDeskService.recordSubmission({ context, submission }));
    if (!alive.current) return;
    if (outcome.status !== 'RECORDED') {
      setFailure(outcome.status);
      setNotice(
        outcome.status === 'REVISION_CHANGED'
          ? 'Another entry changed this case. Review the updated history before recording.'
          : 'The request expired. Review the case before renewing it.',
      );
      await refresh(null);
      return;
    }
    setPending(null);
    setNotice('Submission recorded for review.');
    form.current?.reset();
    setKind('STATEMENT');
    await refresh(null);
  }

  function send(element: HTMLFormElement) {
    const data = new FormData(element),
      field = (key: string) => String(data.get(key) ?? '');
    const occurred = field('receivedAt');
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
      received: {
        recordedAt: new Date().toISOString(),
        occurredAt: occurred ? new Date(occurred).toISOString() : null,
        uncertaintyMs: null,
        basis: 'UNKNOWN',
        evidenceRefs: [],
      },
      ...translation,
    });
    if (!payload.success)
      throw new Error('Check the submission field ' + payload.error.issues[0]?.path.join('.') + '.');
    return record(createCommand(payload.data));
  }
  const needsReview = pending !== null && failure !== null;
  const canConfirm =
    needsReview && !next && !error && (failure === 'EXPIRED' || revision !== pending.payload.expectedCaseRevision);
  return (
    <section className="space-y-3 border-t border-vscode-border pt-4" aria-label="Party submissions">
      <h2 className="text-sm font-semibold">Party submissions</h2>
      <p className="text-sm">
        Case revision {revision}. Statements, responses and requests for withdrawal are received for review.
      </p>
      {error && <InlineError role="alert">{error}</InlineError>}
      {notice && <p role="status">{notice}</p>}
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => refresh(null))}>
        Refresh case history
      </Button>
      <ol className="space-y-2">
        {history.map(({ revision: version, record: item }) => (
          <li key={item.entryId} className="border-l-2 border-vscode-border pl-3">
            <p className="text-sm font-medium">
              {version} · {item.submissionKind.replaceAll('_', ' ')} · Pending review
            </p>
            <p className="whitespace-pre-wrap">{item.text}</p>
            <p className="text-xs">
              Party {item.partyId} · Entered {item.enteredAt}
            </p>
            <p className="break-all text-xs">
              Entry account {item.recordedByPrincipalId} · Entry clerk (person){' '}
              {item.recordedByPersonId ?? 'Not recorded'}
            </p>
            {item.received.occurredAt && <p className="text-xs">Received {item.received.occurredAt}</p>}
            {item.evidenceRefs.map((ref, i) => (
              <p key={i} className="break-all text-xs">
                {ref.kind} · {ref.digest}
              </p>
            ))}
            {item.submissionKind === 'TRANSLATION' && (
              <p className="break-all text-xs">
                {item.translation.sourceLanguage} to {item.translation.targetLanguage} · Translator{' '}
                {item.translation.translatorPersonId} · Translation revision {item.translation.translationRevision} ·{' '}
                {item.translation.confirmation} · Original {item.translation.originalDigest}
              </p>
            )}
          </li>
        ))}
      </ol>
      {history.length === 0 && !error && !busy && <p className="text-sm">No party submissions on this page.</p>}
      {next && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => refresh(next))}>
          Load more history
        </Button>
      )}
      {session.canRecordSubmission && receipt.lifecycle !== 'CLOSED' && (
        <form
          ref={form}
          onSubmit={(e) => {
            e.preventDefault();
            const element = e.currentTarget;
            void run(() => send(element));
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
            <Field label="Submission received at (local time)">
              <input className={blockInputClass} name="receivedAt" type="datetime-local" step="any" />
            </Field>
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
            <Button
              disabled={busy || !canConfirm}
              onClick={() =>
                void run(() => record(createCommand({ ...pending.payload, expectedCaseRevision: revision })))
              }
            >
              Record against revision {revision}
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => void run(() => record(pending))}>
              Retry original submission
            </Button>
          )}
          {needsReview && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setPending(null);
                setNotice(null);
                setFailure(null);
              }}
            >
              Edit submission
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
