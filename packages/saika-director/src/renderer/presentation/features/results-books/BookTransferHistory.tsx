// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from 'react';
import type { BookTransferEvent, ResultsBookExportAttempt } from '@/shared/ipc/contracts';
import { Button } from '../shared/common/Button';
import { inputClass, stackedLabelClass } from '../shared/common/formClasses';
import type { ResultsBookCommands } from './useResultsBookWorkspace';

const labels = {
  DISPATCHED: 'Dispatched',
  RECEIVED: 'Received by system',
  ADOPTED: 'Adopted by system',
  CORRECTION_SENT: 'Correction sent',
} as const;

export function BookTransferHistory({
  bookId,
  attempt,
  edition,
  download,
  current,
  busy,
  record,
}: {
  bookId: string;
  attempt: ResultsBookExportAttempt;
  edition: number;
  download: ResultsBookCommands['downloadStatus'];
  current: boolean;
  busy: boolean;
  record: ResultsBookCommands['recordTransferEvent'];
}) {
  const [eventId, setEventId] = useState(() => crypto.randomUUID());
  const [transferId, setTransferId] = useState('');
  const [selectedEvent, setSelectedEvent] = useState('');
  const events = attempt.transferEvents ?? [];
  const dispatches = events.filter((item) => item.event === 'DISPATCHED');
  const dispatch = dispatches.find((item) => item.id === transferId);
  const history = events.filter((item) => item.transferId === transferId);
  const next: BookTransferEvent['event'][] = [];
  if (!dispatch && current) next.push('DISPATCHED');
  if (dispatch) {
    if (!history.some((item) => item.event === 'RECEIVED')) next.push('RECEIVED');
    else if (!history.some((item) => item.event === 'ADOPTED')) next.push('ADOPTED');
    if (!current) next.push('CORRECTION_SENT');
  }
  const event = next.find((kind) => kind === selectedEvent) ?? next[0];
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    if (!event || !attempt.sha256) return;
    if (
      await record({
        bookId,
        exportId: attempt.id,
        id: eventId,
        transferId: dispatch?.id ?? eventId,
        event,
        sha256: event === 'RECEIVED' || event === 'ADOPTED' ? text('digest') : attempt.sha256,
        recipientSystem: dispatch?.recipientSystem ?? text('recipient'),
        reference: text('reference'),
        occurredAt: new Date(text('time')).toISOString(),
        recordedBy: text('recorder') || undefined,
      })
    ) {
      if (!dispatch) setTransferId(eventId);
      setEventId(crypto.randomUUID());
      form.reset();
    }
  }
  return (
    <details className="mt-2">
      <summary>External system transfers ({dispatches.length})</summary>
      <ul>
        {events.map((item) => (
          <li key={item.id}>
            {item.recipientSystem} · {labels[item.event]} · {new Date(item.occurredAt).toLocaleString()} ·{' '}
            {item.reference}
            <p className="break-all">
              Transfer ID {item.transferId} · Edition status at recording {item.publicationStatus} (revision{' '}
              {item.statusRevision})
            </p>
            {item.headPublicationId && item.headPublicationId !== bookId ? (
              <p>Current publication ID {item.headPublicationId}</p>
            ) : null}
          </li>
        ))}
      </ul>
      <label className={stackedLabelClass}>
        Transfer
        <select className={inputClass} value={transferId} onChange={(e) => setTransferId(e.target.value)}>
          <option value="">{current ? 'New dispatch' : 'Select a recorded dispatch'}</option>
          {dispatches.map((item) => (
            <option key={item.id} value={item.id}>
              {item.recipientSystem} · {item.id}
            </option>
          ))}
        </select>
      </label>
      {dispatch ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() =>
            void download(bookId, {
              transferId: dispatch.id,
              exportId: attempt.id,
              edition,
              fileFormat: attempt.format,
              documentSha256: dispatch.sha256,
              recipientSystem: dispatch.recipientSystem,
            })
          }
        >
          Download transfer notice
        </Button>
      ) : null}
      {next.length ? (
        <form key={transferId} className="mt-2 grid gap-2 md:grid-cols-2" onSubmit={(e) => void submit(e)}>
          {!dispatch ? (
            <label className={stackedLabelClass}>
              Recipient system
              <input className={inputClass} name="recipient" required maxLength={500} />
            </label>
          ) : null}
          <label className={stackedLabelClass}>
            Transfer event
            <select
              className={inputClass}
              name="event"
              value={event}
              onChange={(e) => setSelectedEvent(e.target.value)}
            >
              {next.map((kind) => (
                <option key={kind} value={kind}>
                  {labels[kind]}
                </option>
              ))}
            </select>
          </label>
          <label className={stackedLabelClass}>
            Event time
            <input className={inputClass} type="datetime-local" step="0.001" name="time" required />
          </label>
          {event === 'RECEIVED' || event === 'ADOPTED' ? (
            <label className={stackedLabelClass}>
              SHA-256 from receiver evidence
              <input className={inputClass} name="digest" pattern="[a-f0-9]{64}" maxLength={64} required />
            </label>
          ) : null}
          <label className={stackedLabelClass}>
            Evidence reference
            <input className={inputClass} name="reference" maxLength={1000} required />
          </label>
          <label className={stackedLabelClass}>
            Recorded by (if signed out)
            <input className={inputClass} name="recorder" maxLength={200} />
          </label>
          <Button size="sm" type="submit" disabled={busy}>
            Record transfer event
          </Button>
        </form>
      ) : null}
    </details>
  );
}
