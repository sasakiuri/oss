import { useRef, useState } from 'react';

import type { EquipmentDetails } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { Input } from '../shared/common/Input';

import { EquipmentHistory } from './EquipmentHistory';
import { EquipmentInspectionForm } from './EquipmentInspectionForm';
import { EquipmentList } from './EquipmentList';
import { blankEquipment, localDate } from './equipmentRegisterForm';
import { EquipmentRegistrationForm } from './EquipmentRegistrationForm';
import { useEquipmentRegistry } from './useEquipmentRegistry';

export function EquipmentRegistryPanel({ championshipId }: { championshipId: string }) {
  const registrationSection = useRef<HTMLDetailsElement>(null);
  const [asOfDate, setAsOfDate] = useState(localDate);
  const [officialName, setOfficialName] = useState('');
  const [statement, setStatement] = useState('');
  const [details, setDetails] = useState<EquipmentDetails>({ ...blankEquipment });
  const [equipmentId, setEquipmentId] = useState<string | null>(null);
  const { workspace, busy, error, commands } = useEquipmentRegistry(championshipId, asOfDate);
  const scope = { championshipId, asOfDate, expectedRevision: workspace?.revision ?? 0, officialName, statement };
  const canRecord = Boolean(workspace && officialName.trim() && statement.trim() && !busy);
  return (
    <section className="space-y-4 p-4" aria-label="Equipment register">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold">Equipment register and voluntary inspections</h3>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void commands.reload()}>
          Reload register
        </Button>
      </div>
      <p className="text-sm text-vscode-text-muted">
        Register athlete identities in the championship identity panel first. These records support voluntary equipment
        checks. External ISSF registration and equipment cards must be verified by the official.
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <fieldset disabled={busy} className="grid gap-3 md:grid-cols-3">
        <Input label="Equipment official" value={officialName} onChange={setOfficialName} />
        <Input label="Record statement / correction reason" value={statement} onChange={setStatement} />
        <Input label="Validity assessment date" type="date" value={asOfDate} onChange={setAsOfDate} />
      </fieldset>
      <EquipmentRegistrationForm
        sectionRef={registrationSection}
        athletes={workspace?.athletes}
        details={details}
        onDetailsChange={setDetails}
        equipmentId={equipmentId}
        busy={busy}
        saveDisabled={!canRecord || !details.athleteIdentityId || !details.description.trim()}
        onSave={() =>
          void commands.saveEquipment({ ...scope, equipmentId, details }, (data) => {
            const saved = data.entries.at(-1);
            if (saved?.kind === 'EQUIPMENT') setEquipmentId(saved.equipmentId);
          })
        }
        onNew={() => {
          setEquipmentId(null);
          setDetails({ ...blankEquipment });
        }}
      />
      <EquipmentInspectionForm
        workspace={workspace}
        busy={busy}
        canRecord={canRecord}
        onRecordCalibration={(input) => void commands.recordCalibration({ ...scope, ...input })}
        onRecordInspection={(input) => void commands.recordInspection({ ...scope, ...input })}
      />
      <EquipmentList
        workspace={workspace}
        busy={busy}
        onAmend={(item) => {
          setEquipmentId(item.equipmentId);
          setDetails({ ...item.details });
          if (registrationSection.current) registrationSection.current.open = true;
        }}
      />
      <EquipmentHistory
        workspace={workspace}
        canRecord={canRecord}
        onWithdraw={(withdrawsId) => void commands.withdraw({ ...scope, withdrawsId })}
      />
    </section>
  );
}
