// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import type { EquipmentRegistryWorkspace } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { Input } from '../shared/common/Input';
import { equipmentSelectClass as selectStyle, localDate, type InspectionOutcome } from './equipmentRegisterForm';

/**
 * The daily calibration of a testing instrument and the inspection of listed equipment with the calibration evidence
 * of its testing date. A new testing date clears the chosen evidence.
 */
export function EquipmentInspectionForm({
  workspace,
  busy,
  canRecord,
  onRecordCalibration,
  onRecordInspection,
}: {
  workspace: EquipmentRegistryWorkspace | null;
  busy: boolean;
  /** Whether a record can be made: a loaded register, the attribution, and no command running. */
  canRecord: boolean;
  onRecordCalibration: (input: { testingDate: string; instrument: string; reference: string }) => void;
  onRecordInspection: (input: {
    equipmentId: string;
    testingDate: string;
    outcome: InspectionOutcome;
    testedItems: string;
    calibrationIds: string[];
  }) => void;
}) {
  const [testingDate, setTestingDate] = useState(localDate);
  const [inspectionEquipmentId, setInspectionEquipmentId] = useState('');
  const [outcome, setOutcome] = useState<InspectionOutcome>('INCOMPLETE');
  const [testedItems, setTestedItems] = useState('');
  const [calibrationIds, setCalibrationIds] = useState<string[]>([]);
  const [instrument, setInstrument] = useState('');
  const [reference, setReference] = useState('');
  return (
    <details>
      <summary className="cursor-pointer font-medium">Daily calibration and inspection</summary>
      <fieldset disabled={busy} className="mt-3 space-y-3">
        <Input
          label="Testing date at the venue"
          type="date"
          value={testingDate}
          onChange={(value) => {
            setTestingDate(value);
            setCalibrationIds([]);
          }}
        />
        <div className="grid gap-3 md:grid-cols-3">
          <Input label="Testing instrument" value={instrument} onChange={setInstrument} />
          <Input label="Calibration evidence reference" value={reference} onChange={setReference} />
          <Button
            disabled={!canRecord || !instrument.trim() || !reference.trim()}
            onClick={() => onRecordCalibration({ testingDate, instrument, reference })}
          >
            Record calibration
          </Button>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          Equipment to inspect
          <select
            className={selectStyle}
            value={inspectionEquipmentId}
            onChange={(event) => setInspectionEquipmentId(event.target.value)}
          >
            <option value="">Choose equipment</option>
            {workspace?.equipment
              .filter((item) => !item.details.retired)
              .map((item) => (
                <option key={item.equipmentId} value={item.equipmentId}>
                  {item.athleteName}: {item.details.description}
                </option>
              ))}
          </select>
        </label>
        <div className="text-sm">Calibration evidence for this testing date</div>
        {workspace?.entries
          .filter(
            (entry) =>
              entry.kind === 'CALIBRATION' &&
              entry.testingDate === testingDate &&
              workspace.activeCalibrationIds.includes(entry.id),
          )
          .map(
            (entry) =>
              entry.kind === 'CALIBRATION' && (
                <label className="block text-sm" key={entry.id}>
                  <input
                    type="checkbox"
                    checked={calibrationIds.includes(entry.id)}
                    onChange={(event) =>
                      setCalibrationIds(
                        event.target.checked
                          ? [...calibrationIds, entry.id]
                          : calibrationIds.filter((id) => id !== entry.id),
                      )
                    }
                  />{' '}
                  {entry.instrument} — {entry.reference}
                </label>
              ),
          )}
        {calibrationIds.length === 0 && (
          <p className="text-sm text-vscode-text-muted">
            No calibration selected. The inspection will carry a missing-evidence advisory.
          </p>
        )}
        <Input label="Tests and measurements performed" value={testedItems} onChange={setTestedItems} />
        <label className="flex flex-col gap-1 text-sm">
          Inspection outcome
          <select
            className={selectStyle}
            value={outcome}
            onChange={(event) => setOutcome(event.target.value as InspectionOutcome)}
          >
            <option value="INCOMPLETE">Incomplete</option>
            <option value="PASSED">Passed</option>
            <option value="FAILED">Failed</option>
          </select>
        </label>
        <Button
          disabled={!canRecord || !inspectionEquipmentId || !testedItems.trim()}
          onClick={() =>
            onRecordInspection({
              equipmentId: inspectionEquipmentId,
              testingDate,
              outcome,
              testedItems,
              calibrationIds,
            })
          }
        >
          Record equipment inspection
        </Button>
      </fieldset>
    </details>
  );
}
