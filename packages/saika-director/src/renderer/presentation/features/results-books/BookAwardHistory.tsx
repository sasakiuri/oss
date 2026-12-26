// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from 'react';
import type { ResultsBookDto } from '@/shared/ipc/contracts';
import { BookAwardComparison } from './BookAwardComparison';
import { Button } from '../shared/common/Button';
import { inputClass, stackedLabelClass } from '../shared/common/formClasses';
import type { ResultsBookCommands } from './useResultsBookWorkspace';

export function BookAwardHistory({
  book,
  editions,
  busy,
  record,
}: {
  book: ResultsBookDto;
  editions: ResultsBookDto[];
  busy: boolean;
  record: ResultsBookCommands['recordAward'];
}) {
  const [presentationId, setPresentationId] = useState('');
  const [recordId, setRecordId] = useState(() => crypto.randomUUID());
  const awards = book.awards ?? [];
  const later = editions.filter((edition) => edition.finalizedAt && edition.versionNumber > book.versionNumber);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    const sourceResultId = text('sourceResultId');
    if (
      await record({
        bookId: book.id,
        id: recordId,
        action: presentationId
          ? { kind: 'FOLLOW_UP', presentationId, revisedBookId: text('revised'), disposition: text('disposition') }
          : {
              kind: 'PRESENTED',
              recipient: text('recipient'),
              award: text('award'),
              ...(sourceResultId && { sourceResultId }),
            },
        occurredAt: new Date(text('time')).toISOString(),
        reference: text('reference'),
        recordedBy: text('recorder') || undefined,
      })
    ) {
      setRecordId(crypto.randomUUID());
      setPresentationId('');
      form.reset();
    }
  }
  return (
    <details className="mt-2">
      <summary>Award records ({awards.length})</summary>
      <ul>
        {awards.map(({ id, action, occurredAt, reference, recordedBy }) => (
          <li key={id} className="mt-2">
            <p>{action.kind === 'PRESENTED' ? `${action.recipient} · ${action.award}` : action.disposition}</p>
            <p>
              {new Date(occurredAt).toLocaleString()} · {reference} · {recordedBy}
            </p>
            {action.kind === 'PRESENTED' ? (
              <>
                <p>Presentation ID {id}</p>
                {action.sourceResultId && <p>Source result ID {action.sourceResultId}</p>}
                <BookAwardComparison book={book} editions={editions} presentationId={id} />
              </>
            ) : (
              <p>
                Presentation ID {action.presentationId} · Revised edition{' '}
                {editions.find((edition) => edition.id === action.revisedBookId)?.versionNumber ?? action.revisedBookId}
              </p>
            )}
          </li>
        ))}
      </ul>
      <form className="mt-2 grid gap-2 md:grid-cols-2" onSubmit={(event) => void submit(event)}>
        <label className={stackedLabelClass}>
          Presentation
          <select
            className={inputClass}
            value={presentationId}
            onChange={(event) => setPresentationId(event.target.value)}
          >
            <option value="">New presentation</option>
            {later.length > 0 &&
              awards.map(
                ({ id, action, reference }) =>
                  action.kind === 'PRESENTED' && (
                    <option key={id} value={id}>
                      {action.recipient} · {action.award} · {reference}
                    </option>
                  ),
              )}
          </select>
        </label>
        {presentationId ? (
          <>
            <label className={stackedLabelClass}>
              Revised edition
              <select className={inputClass} name="revised" required defaultValue="">
                <option value="" disabled>
                  Select edition
                </option>
                {later.map((edition) => (
                  <option key={edition.id} value={edition.id}>
                    v{edition.versionNumber} · {edition.id}
                  </option>
                ))}
              </select>
            </label>
            <label className={stackedLabelClass}>
              Action taken
              <textarea className={inputClass} name="disposition" maxLength={2000} required />
            </label>
          </>
        ) : (
          <>
            <label className={stackedLabelClass}>
              Award recipient
              <input className={inputClass} name="recipient" maxLength={500} required />
            </label>
            <label className={stackedLabelClass}>
              Result ID from the certified edition (optional)
              <input className={inputClass} name="sourceResultId" maxLength={36} />
            </label>
            <label className={stackedLabelClass}>
              Award presented
              <input className={inputClass} name="award" maxLength={500} required />
            </label>
          </>
        )}
        <label className={stackedLabelClass}>
          Award event time
          <input className={inputClass} name="time" type="datetime-local" step="0.001" required />
        </label>
        <label className={stackedLabelClass}>
          Award evidence reference
          <input className={inputClass} name="reference" maxLength={1000} required />
        </label>
        <label className={stackedLabelClass}>
          Award recorded by (if signed out)
          <input className={inputClass} name="recorder" maxLength={200} />
        </label>
        <Button type="submit" size="sm" disabled={busy}>
          Record award event
        </Button>
      </form>
    </details>
  );
}
