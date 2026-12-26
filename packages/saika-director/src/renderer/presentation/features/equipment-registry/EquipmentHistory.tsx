// SPDX-License-Identifier: Apache-2.0
import type { EquipmentRegistryWorkspace } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';

/** The append-only register entries; a calibration or inspection that is not withdrawn can be withdrawn. */
export function EquipmentHistory({
  workspace,
  canRecord,
  onWithdraw,
}: {
  workspace: EquipmentRegistryWorkspace | null;
  /** Whether a record can be made: a loaded register, the attribution, and no command running. */
  canRecord: boolean;
  onWithdraw: (entryId: string) => void;
}) {
  const withdrawn = new Set(
    workspace?.entries.flatMap((entry) => (entry.kind === 'WITHDRAWAL' ? [entry.withdrawsId] : [])),
  );
  return (
    <details>
      <summary className="cursor-pointer font-medium">Registration and inspection history</summary>
      <p className="my-2 text-sm text-vscode-text-muted">
        Withdraw incorrect inspection or calibration entries with a reason, then record the correction. Equipment
        amendments keep the earlier details and inspection links.
      </p>
      {workspace?.entries.map((entry) => (
        <div key={entry.id} className="my-2 rounded border border-vscode-border p-2 text-sm">
          <p>
            {entry.kind} · {entry.officialName} · {entry.recordedAt}
            {withdrawn.has(entry.id) ? ' · WITHDRAWN' : ''}
          </p>
          <p>{entry.statement}</p>
          {entry.kind === 'CALIBRATION' && (
            <p>
              {entry.testingDate} · {entry.instrument} · {entry.reference}
            </p>
          )}
          {entry.kind === 'INSPECTION' && (
            <p>
              {entry.testingDate} · {entry.outcome} · {entry.testedItems} ·{' '}
              {workspace.entries.map((record) =>
                record.id === entry.equipmentRecordId && record.kind === 'EQUIPMENT'
                  ? `${record.athleteName}: ${record.details.description} (Serial: ${record.details.serialNumber ?? '—'}, seal: ${record.details.sealNumber ?? '—'})`
                  : null,
              )}
            </p>
          )}
          {entry.kind === 'EQUIPMENT' && (
            <p>
              {entry.athleteName} · {entry.details.description} · {entry.details.manufacturer} ·{' '}
              {entry.details.serialNumber} · {entry.details.calibre} · Seal: {entry.details.sealNumber} · Card:{' '}
              {entry.details.cardReference} · External registration: {entry.details.externalRegistrationReference}
            </p>
          )}
          {entry.kind === 'WITHDRAWAL' && (
            <p>
              Withdraws:{' '}
              {workspace.entries.map((record) =>
                record.id === entry.withdrawsId ? `${record.kind} — ${record.recordedAt} — ${record.statement}` : null,
              )}
            </p>
          )}
          {['CALIBRATION', 'INSPECTION'].includes(entry.kind) && !withdrawn.has(entry.id) && (
            <Button variant="secondary" size="sm" disabled={!canRecord} onClick={() => onWithdraw(entry.id)}>
              Withdraw record
            </Button>
          )}
        </div>
      ))}
    </details>
  );
}
