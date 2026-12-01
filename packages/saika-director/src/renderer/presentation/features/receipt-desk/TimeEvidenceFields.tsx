// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { sourceTimeCandidates } from '@sasakiuri/saika-protocol/v3/source-time';
import { timeEvidenceBases } from '@/shared/ipc/contracts/receiptDesk.contract';
import { Field } from '../shared/common/Field';
import { blockInputClass } from '../shared/common/formClasses';

type TimeInputProps = { name: string; label: string; zone: string };

export function SourceZoneField({
  label,
  zone,
  onChange,
}: {
  label: string;
  zone: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label}>
      <input
        name="sourceZone"
        value={zone}
        onChange={(event) => onChange(event.target.value)}
        className={blockInputClass}
      />
    </Field>
  );
}

export function SourceTimeInput({ name, label, zone }: TimeInputProps) {
  const [local, setLocal] = useState('');
  let offsets: string[] = [];
  if (local && zone) {
    try {
      offsets = sourceTimeCandidates(local, zone.trim()).map((candidate) => candidate.source.offset);
    } catch {
      /* Submission reports an invalid or skipped time. */
    }
  }
  return (
    <div>
      <Field label={label}>
        <input
          className={blockInputClass}
          type="datetime-local"
          step="any"
          name={name}
          value={local}
          onChange={(event) => setLocal(event.target.value)}
        />
      </Field>
      {offsets.length > 1 && (
        <Field label={label + ' UTC offset'}>
          <select key={zone + local} name={name + 'Offset'} defaultValue="" className={blockInputClass}>
            <option value="">Choose the original offset</option>
            {offsets.map((offset) => (
              <option key={offset} value={offset}>
                UTC{offset}
              </option>
            ))}
          </select>
        </Field>
      )}
    </div>
  );
}

export function TimeEvidenceFields({ name, label, zone }: TimeInputProps) {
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
      <SourceTimeInput
        zone={zone}
        name={name + 'RecordedAt'}
        label={
          name === 'received' ? 'Original record entered at (local time)' : label + ' time recorded at (local time)'
        }
      />
      <Field label={label + ' time evidence'}>
        <textarea name={name + 'Evidence'} rows={2} placeholder="DOCUMENT sha256:…" className={blockInputClass} />
      </Field>
    </fieldset>
  );
}
