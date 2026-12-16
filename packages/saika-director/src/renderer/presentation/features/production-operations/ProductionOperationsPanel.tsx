import { useState } from 'react';
import { Megaphone, Music, RefreshCw } from 'lucide-react';

import type { RecordProductionOperationPayload } from '@/shared/ipc/contracts';
import { Button } from '../shared/common/Button';
import { mutedLabelClass, smallBlockInputClass } from '@/renderer/presentation/features/shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';
import { useProductionOperations } from './useProductionOperations';

interface ProductionOperationsPanelProps {
  competitionId: string;
  competitionTypeId: string;
  roundName: string;
  phase: string;
}

export function ProductionOperationsPanel(props: ProductionOperationsPanelProps) {
  const [officialName, setOfficialName] = useState('');
  const [statement, setStatement] = useState('External sound and production system checked');
  const { assessment, busy, error, load, record: recordOperation } = useProductionOperations(props);

  const record = (action: RecordProductionOperationPayload['action']) =>
    recordOperation(action, { officialName, statement });

  const enabled = Boolean(officialName.trim() && statement.trim() && !busy);
  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-vscode-text">
            <Music size={16} aria-hidden="true" /> Music and production
          </h2>
          <p className="mt-1 text-xs text-vscode-text-muted">
            External-system operational ledger · policy {assessment?.mode ?? '…'} ·{' '}
            {assessment?.ready ? 'ready' : 'action advised'}
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void load()} disabled={busy}>
          <RefreshCw size={13} aria-hidden="true" /> Refresh
        </Button>
      </header>
      {error && <InlineError>{error}</InlineError>}
      <div className="grid gap-2 md:grid-cols-2">
        <label className={mutedLabelClass}>
          Official / sound technician
          <input
            className={smallBlockInputClass}
            value={officialName}
            onChange={(event) => setOfficialName(event.target.value)}
          />
        </label>
        <label className={mutedLabelClass}>
          Audit statement
          <input
            className={smallBlockInputClass}
            value={statement}
            onChange={(event) => setStatement(event.target.value)}
          />
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={assessment?.musicPlaying ? 'secondary' : 'primary'}
          disabled={!enabled}
          onClick={() => void record(assessment?.musicPlaying ? 'MUSIC_STOPPED' : 'MUSIC_STARTED')}
        >
          {assessment?.musicPlaying ? 'Record music stopped' : 'Record music started'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={!enabled}
          onClick={() =>
            void record(assessment?.musicProgramApproved ? 'MUSIC_PROGRAM_APPROVAL_REVOKED' : 'MUSIC_PROGRAM_APPROVED')
          }
        >
          {assessment?.musicProgramApproved ? 'Revoke music approval' : 'TD approve music programme'}
        </Button>
        {props.roundName === 'Final' && (
          <Button
            size="sm"
            variant="secondary"
            disabled={!enabled}
            onClick={() =>
              void record(
                assessment?.finalProductionConfirmed ? 'FINAL_PRODUCTION_REVOKED' : 'FINAL_PRODUCTION_CONFIRMED',
              )
            }
          >
            {assessment?.finalProductionConfirmed ? 'Revoke production check' : 'Confirm Final production'}
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={!enabled} onClick={() => void record('ANNOUNCEMENT_NOTE')}>
          <Megaphone size={13} aria-hidden="true" /> Record announcement note
        </Button>
      </div>
      {assessment && (
        <div className="text-xs text-vscode-text-muted">
          <p>{assessment.ruleReferences.join(' · ')}</p>
          {assessment.guidance.map((item) => (
            <p key={item} className="mt-1 text-vscode-warning">
              {item}
            </p>
          ))}
          {assessment.mode === 'ADVISORY' && !assessment.ready && (
            <p className="mt-1">Advisory mode records the gap without blocking Lane commands.</p>
          )}
        </div>
      )}
    </div>
  );
}
