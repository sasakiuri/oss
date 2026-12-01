// SPDX-License-Identifier: MIT
import { timeEvidenceBases } from '@/shared/ipc/contracts/receiptDesk.contract';
import { Field } from '../shared/common/Field';
import { blockInputClass } from '../shared/common/formClasses';

export function TimeEvidenceFields({ name, label }: { name: string; label: string }) {
  return (
    <fieldset className="mt-2 grid gap-2 sm:grid-cols-2">
      <legend>{label} time</legend>
      <Field label={label + ' time basis'}>
        <select name={name + 'Basis'} className={blockInputClass} defaultValue="UNKNOWN">
          {timeEvidenceBases.map((basis) => (
            <option key={basis}>{basis}</option>
          ))}
        </select>
      </Field>
      <Field label={label + ' uncertainty (ms)'}>
        <input name={name + 'Uncertainty'} inputMode="numeric" className={blockInputClass} />
      </Field>
      <Field
        label={
          name === 'received' ? 'Original record entered at (local time)' : label + ' time recorded at (local time)'
        }
      >
        <input name={name + 'RecordedAt'} type="datetime-local" step="any" className={blockInputClass} />
      </Field>
      <Field label={label + ' time evidence'}>
        <textarea name={name + 'Evidence'} rows={2} placeholder="DOCUMENT sha256:…" className={blockInputClass} />
      </Field>
    </fieldset>
  );
}
