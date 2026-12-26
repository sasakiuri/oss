// SPDX-License-Identifier: Apache-2.0
import type { RefObject } from 'react';

import type { EquipmentAthlete, EquipmentDetails } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { Input } from '../shared/common/Input';
import { equipmentSelectClass as selectStyle, equipmentTextFields as fields } from './equipmentRegisterForm';

/** The details of new equipment, or of listed equipment to amend; an amendment keeps the athlete and category. */
export function EquipmentRegistrationForm({
  sectionRef,
  athletes,
  details,
  onDetailsChange,
  equipmentId,
  busy,
  saveDisabled,
  onSave,
  onNew,
}: {
  sectionRef: RefObject<HTMLDetailsElement | null>;
  athletes: EquipmentAthlete[] | undefined;
  details: EquipmentDetails;
  onDetailsChange: (details: EquipmentDetails) => void;
  /** The listed equipment being amended, or null for new equipment. */
  equipmentId: string | null;
  busy: boolean;
  saveDisabled: boolean;
  onSave: () => void;
  onNew: () => void;
}) {
  return (
    <details ref={sectionRef}>
      <summary className="cursor-pointer font-medium">Register or amend equipment</summary>
      <fieldset disabled={busy} className="mt-3 grid gap-3 md:grid-cols-3">
        <label className="flex flex-col gap-1 text-sm">
          Registered athlete
          <select
            className={selectStyle}
            value={details.athleteIdentityId}
            disabled={equipmentId !== null}
            onChange={(event) => onDetailsChange({ ...details, athleteIdentityId: event.target.value })}
          >
            <option value="">Choose athlete</option>
            {athletes?.map((athlete) => (
              <option key={athlete.id} value={athlete.id}>
                {athlete.name}
                {athlete.issfId ? ` (${athlete.issfId})` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Equipment category
          <select
            className={selectStyle}
            value={details.category}
            disabled={equipmentId !== null}
            onChange={(event) =>
              onDetailsChange({ ...details, category: event.target.value as EquipmentDetails['category'] })
            }
          >
            {['RIFLE', 'PISTOL', 'JACKET', 'TROUSERS', 'SHOES', 'CYLINDER', 'OTHER'].map((category) => (
              <option key={category}>{category}</option>
            ))}
          </select>
        </label>
        {fields.map(([key, label]) => (
          <Input
            key={key}
            label={label}
            value={details[key] ?? ''}
            onChange={(value) => onDetailsChange({ ...details, [key]: key === 'description' ? value : value || null })}
          />
        ))}
        <Input
          label="Cylinder manufacture date"
          type="date"
          value={details.manufacturedOn ?? ''}
          onChange={(value) => onDetailsChange({ ...details, manufacturedOn: value || null })}
        />
        <Input
          label="Manufacturer validity date"
          type="date"
          value={details.validUntil ?? ''}
          onChange={(value) => onDetailsChange({ ...details, validUntil: value || null })}
        />
        <label className="text-sm">
          <input
            type="checkbox"
            checked={details.retired}
            onChange={(event) => onDetailsChange({ ...details, retired: event.target.checked })}
          />{' '}
          Retired from register
        </label>
        <Button disabled={saveDisabled} onClick={onSave}>
          {equipmentId ? 'Save equipment amendment' : 'Register equipment'}
        </Button>
        <Button variant="secondary" onClick={onNew}>
          New equipment form
        </Button>
      </fieldset>
    </details>
  );
}
