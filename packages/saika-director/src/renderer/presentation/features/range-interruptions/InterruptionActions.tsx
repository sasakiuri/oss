// SPDX-License-Identifier: Apache-2.0
import { PauseCircle, Play } from 'lucide-react';
import type { RangeInterruptionCaseDto } from '@/shared/ipc/contracts';
import { Button } from '../shared/common/Button';

import { GrantForm } from './GrantForm';
import { EndInterruptionForm, LaneOperationForm, GenericEntryForm } from './InterruptionRecordForms';
import { QualificationRecoveryDecisionForm } from './QualificationRecoveryDecisionForm';
import { TargetRecoveryForm } from './TargetRecoveryForm';
import type { interruptionControls } from './interruptionControls';
import type { DetailAction, RangeInterruptionCommands } from './interruptionPresentationTypes';

type Controls = ReturnType<typeof interruptionControls>;

interface ActionProps {
  controls: Controls;
  saving: boolean;
  onAction: (action: DetailAction) => void;
}

export function InterruptionButtons({ controls, saving, onAction }: ActionProps) {
  const { laneControlAvailable, latestQualificationDecision } = controls;
  return (
    <div className="mt-3 flex flex-wrap gap-2 border-t border-vscode-border pt-3">
      {controls.showPause && (
        <Button size="sm" variant="secondary" disabled={saving} onClick={() => onAction('PAUSE')}>
          <PauseCircle size={13} aria-hidden="true" /> {laneControlAvailable ? 'Apply Lane STOP' : 'Apply range STOP'}
        </Button>
      )}
      {controls.showEnd && (
        <Button size="sm" disabled={saving} onClick={() => onAction('end')}>
          End interruption
        </Button>
      )}
      {controls.showGrant && (
        <Button size="sm" disabled={saving} onClick={() => onAction('grant')}>
          Record official grant
        </Button>
      )}
      {controls.showQualificationDecision && (
        <Button
          size="sm"
          disabled={saving || controls.qualificationDecisionLocked}
          onClick={() => onAction('qualification-decision')}
        >
          {latestQualificationDecision ? 'Supersede recovery decision' : 'Record official recovery decision'}
        </Button>
      )}
      {controls.showTargetRecovery && (
        <Button size="sm" variant="secondary" disabled={saving} onClick={() => onAction('recovery')}>
          Record target recovery
        </Button>
      )}
      {controls.resumeGrant && (
        <Button
          size="sm"
          disabled={saving || (controls.resumeGrant.authorizedRemainingSeconds ?? 0) <= 0}
          onClick={() => onAction('RESUME')}
        >
          <Play size={13} aria-hidden="true" /> {laneControlAvailable ? 'Apply Lane resume' : 'Apply range resume'}
        </Button>
      )}
      {controls.showMatchResume && (
        <Button size="sm" disabled={saving} onClick={() => onAction('MATCH_RESUME')}>
          Resume MATCH fire
        </Button>
      )}
      <Button size="sm" variant="secondary" disabled={saving} onClick={() => onAction('entry')}>
        Record action
      </Button>
    </div>
  );
}

export function InterruptionNotices({ controls }: { controls: Controls }) {
  const { outstandingRecovery } = controls;
  return (
    <>
      {!controls.operationalRecoveryComplete && (
        <p className="mt-3 text-xs leading-5 text-vscode-warning">
          Complete the Lane resume sequence before closing or voiding this record.
        </p>
      )}
      {outstandingRecovery === 'DECISION' && (
        <p className="mt-3 text-xs leading-5 text-vscode-warning">
          Record an official 25m recovery decision before closing this record.
        </p>
      )}
      {outstandingRecovery !== null && outstandingRecovery !== 'DECISION' && (
        <p className="mt-3 text-xs leading-5 text-vscode-warning">
          Apply the authorized competition-series recovery or retain-series settlement before closing this record.
        </p>
      )}
      {controls.qualificationDecisionLocked && (
        <p className="mt-3 text-xs leading-5 text-vscode-dimmed">
          The latest recovery decision is locked after an operation is requested, while firing is active, or while
          adjudication is pending.
        </p>
      )}
    </>
  );
}

interface ActionFormProps extends ActionProps {
  interruption: RangeInterruptionCaseDto;
  action: DetailAction;
  commands: RangeInterruptionCommands;
}

export function InterruptionActionForm({
  controls,
  saving,
  onAction,
  interruption,
  action,
  commands,
}: ActionFormProps) {
  const onCancel = () => onAction(null);
  const fields = { interruption, saving, onCancel };
  switch (action) {
    case 'end':
      return <EndInterruptionForm {...fields} onSubmitCommand={commands.appendEntry} />;
    case 'grant':
      return <GrantForm {...fields} onSubmitCommand={commands.appendEntry} />;
    case 'qualification-decision':
      return <QualificationRecoveryDecisionForm {...fields} onSubmitCommand={commands.recordQualificationDecision} />;
    case 'recovery':
      return <TargetRecoveryForm {...fields} onSubmitCommand={commands.recordTargetRecovery} />;
    case 'entry':
      if (interruption.status === 'VOID') return null;
      return (
        <GenericEntryForm
          {...fields}
          allowFinalization={controls.allowFinalization}
          onSubmitCommand={commands.appendEntry}
        />
      );
  }
  const { form } = controls;
  if (!form) return null;
  /** Closes the operation form when its command succeeded. */
  const submitAndClose = async (command: Promise<boolean>) => {
    if (await command) onAction(null);
  };

  return (
    <LaneOperationForm
      key={`${form.operation}-${form.target.kind}`}
      title={form.title}
      description={form.description}
      submitLabel={form.submitLabel}
      defaultOfficial={form.defaultOfficial}
      saving={saving}
      onCancel={onCancel}
      onSubmit={(officialName) => {
        const { operation, target } = form;
        const input = { caseId: interruption.id, competitionId: target.competitionId, operation, officialName };
        return submitAndClose(
          target.kind === 'lane'
            ? commands.applyLaneCommand(input)
            : commands.applyRangeCommand({ ...input, targetLaneIds: target.targetLaneIds }),
        );
      }}
    />
  );
}
