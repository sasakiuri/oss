import { useState, type FormEvent } from 'react';
import type { BookCorrectionNotice } from '@/shared/ipc/contracts';
import { Button } from '../shared/common/Button';
import { inputClass, stackedLabelClass } from '../shared/common/formClasses';
import type { ResultsBookCommands } from './useResultsBookWorkspace';

export function BookCorrectionNotices({
  bookId,
  notices,
  busy,
  record,
}: {
  bookId: string;
  notices: readonly BookCorrectionNotice[];
  busy: boolean;
  record: ResultsBookCommands['recordCorrectionNotice'];
}) {
  const [id, setId] = useState(() => crypto.randomUUID());
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    if (
      await record({
        id,
        bookId,
        audience: text('audience'),
        noticeReference: text('noticeReference'),
        recoveryLimits: text('recoveryLimits'),
        notifiedAt: new Date(text('notifiedAt')).toISOString(),
        recordedBy: text('recordedBy') || undefined,
      })
    ) {
      setId(crypto.randomUUID());
      form.reset();
    }
  }
  return (
    <details className="mt-2">
      <summary>Correction notices ({notices.length})</summary>
      <ul>
        {notices.map((notice) => (
          <li key={notice.id} className="mt-2">
            <p>
              {new Date(notice.notifiedAt).toLocaleString()} · {notice.audience} · {notice.noticeReference}
            </p>
            <p>Recovery limits: {notice.recoveryLimits}</p>
            <p>
              Recorded by {notice.recordedBy} · {new Date(notice.recordedAt).toLocaleString()}
            </p>
          </li>
        ))}
      </ul>
      <form onSubmit={(event) => void submit(event)} className="mt-2 grid gap-2 md:grid-cols-2">
        <label className={stackedLabelClass}>
          Recipients and channel
          <input className={inputClass} name="audience" required maxLength={500} />
        </label>
        <label className={stackedLabelClass}>
          Notice issued at
          <input className={inputClass} name="notifiedAt" type="datetime-local" required />
        </label>
        <label className={stackedLabelClass}>
          Correction notice reference
          <input className={inputClass} name="noticeReference" required maxLength={1000} />
        </label>
        <label className={stackedLabelClass}>
          Limits on recovering distributed copies
          <textarea className={inputClass} name="recoveryLimits" required maxLength={2000} />
        </label>
        <label className={stackedLabelClass}>
          Notice recorded by (if signed out)
          <input className={inputClass} name="recordedBy" maxLength={200} />
        </label>
        <Button type="submit" size="sm" disabled={busy}>
          Record issued notice
        </Button>
      </form>
    </details>
  );
}
