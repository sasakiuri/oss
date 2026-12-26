// SPDX-License-Identifier: Apache-2.0
import type { FormEvent } from 'react';
import type { RecordDeadlineRulingPayload } from '@/shared/ipc/contracts/resultPublication.contract';

import { Button } from '../shared/common/Button';
import { fullWidthInputClass } from '../shared/common/formClasses';

type RulingFacts = Omit<RecordDeadlineRulingPayload, 'preliminaryId' | 'resultScope' | 'eventId'>;

export function RevisedPostingRulingForm({
  busy,
  onRecord,
}: {
  busy: boolean;
  onRecord: (facts: RulingFacts) => Promise<boolean>;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const value = (name: keyof RulingFacts) => String(fields.get(name) ?? '').trim();
    void onRecord({
      protestEndsAt: new Date(value('protestEndsAt') + 'Z').toISOString(),
      issuedBy: value('issuedBy'),
      ruleReference: value('ruleReference'),
      reason: value('reason'),
      evidenceReference: value('evidenceReference'),
      recordedBy: value('recordedBy'),
    });
  }
  return (
    <form onSubmit={submit}>
      <fieldset disabled={busy} className="grid gap-3 border-t border-vscode-border pt-4 text-xs">
        <legend className="text-[13px] font-semibold">Deadline ruling for this posting</legend>
        <p>
          Transcribe the deadline and grounds from the signed ruling. Include the document reference even when the
          original deadline is retained.
        </p>
        <label>
          Deadline in the ruling (UTC)
          <input
            className={fullWidthInputClass}
            name="protestEndsAt"
            type="datetime-local"
            step="0.001"
            min="0001-01-01T00:00"
            max="9999-12-31T23:59:59.999"
            required
          />
        </label>
        <label>
          Issuing authority
          <input className={fullWidthInputClass} name="issuedBy" maxLength={200} required />
        </label>
        <label>
          Adopted rule and clause
          <input className={fullWidthInputClass} name="ruleReference" maxLength={1000} required />
        </label>
        <label>
          Grounds for the deadline
          <textarea className={fullWidthInputClass} name="reason" maxLength={2000} required />
        </label>
        <label>
          Signed ruling reference
          <input className={fullWidthInputClass} name="evidenceReference" maxLength={1000} required />
        </label>
        <label>
          Recorder name
          <input className={fullWidthInputClass} name="recordedBy" maxLength={200} required />
        </label>
        <Button type="submit" size="sm" variant="secondary">
          Record signed ruling
        </Button>
      </fieldset>
    </form>
  );
}
