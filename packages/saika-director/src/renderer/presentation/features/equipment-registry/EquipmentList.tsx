// SPDX-License-Identifier: Apache-2.0
import type { EquipmentRegistryWorkspace } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';

type ListedEquipment = EquipmentRegistryWorkspace['equipment'][number];

/** The registered equipment with its advisories and current inspection. */
export function EquipmentList({
  workspace,
  busy,
  onAmend,
}: {
  workspace: EquipmentRegistryWorkspace | null;
  busy: boolean;
  onAmend: (item: ListedEquipment) => void;
}) {
  return (
    <div className="space-y-3">
      {workspace?.equipment.map((item) => {
        const inspection = workspace.entries.find((entry) => entry.id === item.currentInspectionId);
        return (
          <div key={item.equipmentId} className="rounded border border-vscode-border p-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <strong>
                {item.athleteName}: {item.details.description}
              </strong>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => onAmend(item)}>
                Amend equipment
              </Button>
            </div>
            <p>
              {item.details.category} · Serial: {item.details.serialNumber ?? '—'} · Seal:{' '}
              {item.details.sealNumber ?? '—'} · Inspections: {item.inspectionCount}
            </p>
            {item.advisories.map((advisory) => (
              <p key={advisory} className="text-vscode-text-muted">
                {advisory}
              </p>
            ))}
            <p>
              Current inspection:{' '}
              {inspection?.kind === 'INSPECTION' ? `${inspection.outcome} (${inspection.testingDate})` : 'None'}
            </p>
          </div>
        );
      })}
    </div>
  );
}
