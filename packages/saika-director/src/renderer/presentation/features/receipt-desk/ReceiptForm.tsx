// SPDX-License-Identifier: MIT
import { readEvidenceRefs } from './receiptEvidence';
import { useState } from 'react';
import {
  caseKinds,
  evidenceKinds,
  receiptPayload,
  type DeskContext,
  type DeskReceiptPayload,
} from '@/shared/ipc/contracts/receiptDesk.contract';
import { Button } from '../shared/common/Button';
import { Field } from '../shared/common/Field';
import { blockInputClass } from '../shared/common/formClasses';

function buildReceipt(form: HTMLFormElement, context: DeskContext, caseId: string) {
  const data = new FormData(form);
  const value = (key: string) => String(data.get(key) ?? '');
  const nullable = (key: string) => value(key) || null;
  const ids = (key: string) =>
    value(key)
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean);
  const now = new Date().toISOString();
  const temporal = (key: string) => {
    const raw = value(key);
    return {
      occurredAt: raw ? new Date(raw).toISOString() : null,
      recordedAt: key === 'received' && value('sourceRecorded') ? new Date(value('sourceRecorded')).toISOString() : now,
      uncertaintyMs: null,
      basis: 'UNKNOWN',
      evidenceRefs: [],
    };
  };
  const evidenceRefs = readEvidenceRefs(value('evidence'));
  const eventIds = ids('eventIds'),
    roundIds = ids('roundIds'),
    attemptIds = ids('attemptIds');
  const coverage = value('coverage');
  if (
    (coverage === 'MEET' && eventIds.length) ||
    (coverage !== 'ROUNDS' && roundIds.length) ||
    (coverage !== 'TARGETS' && attemptIds.length)
  )
    throw new Error('The scope IDs do not match the selected scope.');
  if ((coverage === 'ROUNDS' && !roundIds.length) || (coverage === 'TARGETS' && !attemptIds.length))
    throw new Error('Enter the IDs for the selected scope.');
  if (coverage !== 'MEET' && !eventIds.length) throw new Error('Specify the event for round or attempt scope.');
  const relationship = nullable('relationship'),
    representativeRef = nullable('representativeRef');
  if (representativeRef && !relationship) throw new Error('Describe the representative relationship.');
  const result = receiptPayload.safeParse({
    caseId,
    caseKind: value('caseKind'),
    ...(value('decisionId') ? { appealedDecisionId: value('decisionId') } : {}),
    scope: {
      meetId: context.meetId,
      coverage,
      eventIds,
      roundIds,
      attemptIds,
      cellIds: ids('cellIds'),
    },
    facts: value('facts'),
    requestedRelief: nullable('relief'),
    evidenceRefs,
    reporterDescription: nullable('reporter'),
    reportedByRef: nullable('reporterId'),
    representation: relationship ? { representativeRef, relationship } : null,
    receivedByPersonId: nullable('receiver'),
    receiptEvidence: temporal('received'),
    incidentTime: value('incident') ? temporal('incident') : null,
    reportedTime: value('reported') ? temporal('reported') : null,
    synchronizedAt: value('sourceSynchronized') ? new Date(value('sourceSynchronized')).toISOString() : null,
    medium: value('medium'),
    language: nullable('language'),
    sourceReceiptNumber: nullable('sourceNumber'),
  });
  if (!result.success) throw new Error('Check the receipt field ' + result.error.issues[0]?.path.join('.') + '.');
  return result.data;
}

export function ReceiptForm({
  context,
  canLinkAppeal,
  busy,
  onSubmit,
  onError,
}: {
  context: DeskContext;
  canLinkAppeal: boolean;
  busy: boolean;
  onSubmit: (receipt: DeskReceiptPayload) => void;
  onError: (message: string) => void;
}) {
  const [appealSelected, setAppealSelected] = useState(false);
  const [caseId] = useState(() => crypto.randomUUID());
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        try {
          onSubmit(buildReceipt(event.currentTarget, context, caseId));
        } catch (error) {
          onError(error instanceof Error ? error.message : 'Check the receipt fields.');
        }
      }}
    >
      <fieldset disabled={busy} className="space-y-3">
        <legend className="mb-2 text-sm font-semibold">New receipt</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Case route">
            <select
              className={blockInputClass}
              name="caseKind"
              defaultValue="GENERAL_PROTEST"
              onChange={(event) => setAppealSelected(event.target.value === 'APPEAL')}
            >
              {caseKinds.map((k) => (
                <option key={k} value={k}>
                  {k.replaceAll('_', ' ')}
                </option>
              ))}
            </select>
          </Field>
          {appealSelected && canLinkAppeal && (
            <Field label="Decision ID (if known)">
              <input className={blockInputClass} name="decisionId" />
            </Field>
          )}
          <Field label="Scope">
            <select className={blockInputClass} name="coverage" defaultValue="" required>
              <option value="">Choose scope</option>
              <option value="MEET">Whole meet</option>
              <option value="EVENTS">Events</option>
              <option value="ROUNDS">Rounds within events</option>
              <option value="TARGETS">Attempts within events</option>
            </select>
          </Field>
          <Field label="Submission medium">
            <select className={blockInputClass} name="medium" defaultValue="" required>
              <option value="">Choose medium</option>
              {['ORAL', 'PAPER', 'ELECTRONIC', 'UNKNOWN'].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Original statement">
          <textarea name="facts" className={blockInputClass} rows={3} maxLength={2000} required />
        </Field>
        <Field label="Requested remedy">
          <textarea name="relief" className={blockInputClass} rows={2} maxLength={2000} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Reporter (if known)">
            <input name="reporter" className={blockInputClass} maxLength={2000} />
          </Field>
          <Field label="Language of original">
            <input name="language" className={blockInputClass} maxLength={120} />
          </Field>
          <Field label="Reported at (local time)">
            <input name="reported" type="datetime-local" step="any" className={blockInputClass} />
          </Field>
          <Field label="Received at (local time)">
            <input name="received" type="datetime-local" step="any" className={blockInputClass} />
          </Field>
        </div>
        <details>
          <summary>People, original register and scope</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {(
              [
                ['reporterId', 'Reporter ID'],
                ['representativeRef', 'Representative ID'],
                ['relationship', 'Representative relationship'],
                ['receiver', 'Original receiver ID'],
                ['sourceNumber', 'Original receipt number'],
                ['eventIds', 'Event IDs'],
                ['roundIds', 'Round IDs'],
                ['attemptIds', 'Attempt IDs'],
                ['cellIds', 'Cell IDs'],
              ] as const
            ).map(([key, label]) => (
              <Field key={key} label={label}>
                <input className={blockInputClass} name={key} />
              </Field>
            ))}
            <Field label="Original record entered at (local time)">
              <input name="sourceRecorded" type="datetime-local" step="any" className={blockInputClass} />
            </Field>
            <Field label="Original synchronized at (local time)">
              <input name="sourceSynchronized" type="datetime-local" step="any" className={blockInputClass} />
            </Field>
            <Field label="Incident at (local time)">
              <input name="incident" type="datetime-local" step="any" className={blockInputClass} />
            </Field>
          </div>
          <p className="mt-2 text-xs">
            Enter IDs for the selected scope. Leave unknown times and unidentified persons blank.
          </p>
        </details>
        <details>
          <summary>Evidence references</summary>
          <Field label="Kind and SHA-256 digest, one per line">
            <textarea name="evidence" rows={2} className={blockInputClass} placeholder="DOCUMENT sha256:…" />
          </Field>
          <p className="mt-2 text-xs">{evidenceKinds.join(', ')}</p>
        </details>
        <Button type="submit" disabled={busy}>
          Record receipt
        </Button>
      </fieldset>
    </form>
  );
}
