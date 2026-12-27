// SPDX-License-Identifier: Apache-2.0
import { Fragment } from 'react';
import { PauseCircle, Play } from 'lucide-react';

import type { RangeInterruptionCaseDto, CaseScopePayload } from '@/shared/ipc/contracts';
import { Detail } from '../shared/cases/CaseFields';
import { LinkCaseScopeForm } from '../shared/cases/LinkCaseScopeForm';
import { unlinkedCaseScopes } from '../shared/cases/caseScopes';
import { Button } from '../shared/common/Button';

import { AuditHistory } from './AuditHistory';
import { GrantForm } from './GrantForm';
import { statusClass, formatDuration, shortLane } from './interruptionFormatting';
import {
  type RangeInterruptionCommands,
  type RangeInterruptionLaneOption,
  type DetailAction,
} from './interruptionPresentationTypes';
import { EndInterruptionForm, LaneOperationForm, GenericEntryForm } from './InterruptionRecordForms';
import { interruptionControls } from './interruptionControls';
import {
  QualificationRecoveryDecisionHistory,
  QualificationRecoveryDecisionForm,
} from './QualificationRecoveryDecisionForm';
import { QualificationRecoveryExecutionPanel } from './QualificationRecoveryExecutionPanel';
import { QualificationRecoverySettlementPanel } from './QualificationRecoverySettlementPanel';
import { RecommendationPanel } from './RecommendationPanel';
import { TargetRecoveryForm } from './TargetRecoveryForm';
import { lowerCaseLabel } from '@/renderer/presentation/formatters/enumLabel';

export function InterruptionDetail({
  interruption,
  additionalScopes,
  lanes,
  competitionId,
  saving,
  action,
  onAction,
  commands,
}: {
  interruption: RangeInterruptionCaseDto;
  additionalScopes: readonly CaseScopePayload[];
  lanes: readonly RangeInterruptionLaneOption[];
  competitionId?: string;
  saving: boolean;
  action: DetailAction;
  onAction: (action: DetailAction) => void;
  commands: RangeInterruptionCommands;
}) {
  const controls = interruptionControls(interruption, lanes, action, competitionId);
  const { lane, laneControlAvailable, form, latestQualificationDecision, outstandingRecovery } = controls;
  const missingScopes = unlinkedCaseScopes(interruption.scopes, additionalScopes);
  /** Closes the operation form when its command succeeded. */
  const submitAndClose = async (command: Promise<boolean>) => {
    if (await command) onAction(null);
  };

  return (
    <div className="space-y-3">
      <div className="rounded-[3px] border border-vscode-border bg-vscode-bg p-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-vscode-text">{interruption.summary}</h3>
            <p className="mt-1 text-xs text-vscode-text-muted">
              {lowerCaseLabel(interruption.cause)} · {new Date(interruption.startedAt).toLocaleString()} · Record{' '}
              {interruption.id.slice(0, 8)}
            </p>
          </div>
          <span className={`text-xs font-semibold ${statusClass(interruption.status)}`}>
            {lowerCaseLabel(interruption.status)}
          </span>
        </div>
        <dl className="mt-3 grid gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
          <Detail
            label="Affected point"
            value={interruption.firingPointNumber ? `Firing point ${interruption.firingPointNumber}` : 'Range-wide'}
          />
          <Detail label="Athlete" value={interruption.athleteName ?? 'Not recorded'} />
          <Detail label="Phase" value={interruption.phase} />
          <Detail label="Time at interruption" value={formatDuration(interruption.remainingSecondsAtStart)} />
          <Detail label="Opened by" value={interruption.openedBy} />
          {interruption.qualificationTimedTargetContext && (
            <Detail
              label="25m series snapshot"
              value={`${interruption.qualificationTimedTargetContext.stageId} · series ${interruption.qualificationTimedTargetContext.seriesIndex} · ${interruption.qualificationTimedTargetContext.recordedShots}/${interruption.qualificationTimedTargetContext.seriesShotLimit} shots`}
            />
          )}
          <Detail
            label="Lane state"
            value={
              lane?.interruption
                ? `${lowerCaseLabel(lane.interruption.status)} · ${lane.interruption.interruptionId.slice(0, 8)}`
                : laneControlAvailable
                  ? 'No retained interruption state'
                  : 'Not connected'
            }
          />
        </dl>
        <p className="mt-3 whitespace-pre-wrap border-t border-vscode-border pt-3 text-[13px] leading-5 text-vscode-text">
          {interruption.details}
        </p>
        {interruption.status !== 'VOID' && (
          <div className="mt-3 flex flex-wrap gap-2 border-t border-vscode-border pt-3">
            {controls.showPause && (
              <Button size="sm" variant="secondary" disabled={saving} onClick={() => onAction('PAUSE')}>
                <PauseCircle size={13} aria-hidden="true" />{' '}
                {laneControlAvailable ? 'Apply Lane STOP' : 'Apply range STOP'}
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
                <Play size={13} aria-hidden="true" />{' '}
                {laneControlAvailable ? 'Apply Lane resume' : 'Apply range resume'}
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
        )}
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
      </div>

      {interruption.recommendation && <RecommendationPanel interruption={interruption} />}

      {interruption.qualificationTimedTargetRecoveryDecisions.length > 0 && (
        <QualificationRecoveryDecisionHistory decisions={interruption.qualificationTimedTargetRecoveryDecisions} />
      )}

      {latestQualificationDecision && (
        <Fragment key={latestQualificationDecision.id}>
          <QualificationRecoveryExecutionPanel
            interruption={interruption}
            competitionId={competitionId}
            saving={saving}
            onStart={async (decisionId, phase) => {
              if (!competitionId) return false;
              return commands.startQualificationRecovery({ caseId: interruption.id, decisionId, competitionId, phase });
            }}
            onCancel={(runId, reason) =>
              commands.cancelQualificationRecovery({ caseId: interruption.id, runId, reason })
            }
            onAdjudicate={(runId, appliedBy, statement) =>
              commands.adjudicateQualificationRecovery({ caseId: interruption.id, runId, appliedBy, statement })
            }
          />
          <QualificationRecoverySettlementPanel
            interruption={interruption}
            competitionId={competitionId}
            saving={saving}
            onApply={async (decisionId, appliedBy, statement) => {
              if (!competitionId) return false;
              return commands.applyQualificationSettlement({
                caseId: interruption.id,
                decisionId,
                competitionId,
                appliedBy,
                statement,
              });
            }}
          />
        </Fragment>
      )}

      {missingScopes.map((scope) => (
        <LinkCaseScopeForm
          key={`${scope.scopeType}:${scope.scopeId}`}
          caseId={interruption.id}
          scope={scope}
          saving={saving}
          onLink={commands.linkScope}
        />
      ))}

      {action === 'end' && (
        <EndInterruptionForm
          interruption={interruption}
          saving={saving}
          onCancel={() => onAction(null)}
          onSubmitCommand={commands.appendEntry}
        />
      )}
      {action === 'grant' && (
        <GrantForm
          interruption={interruption}
          saving={saving}
          onCancel={() => onAction(null)}
          onSubmitCommand={commands.appendEntry}
        />
      )}
      {action === 'qualification-decision' && (
        <QualificationRecoveryDecisionForm
          interruption={interruption}
          saving={saving}
          onCancel={() => onAction(null)}
          onSubmitCommand={commands.recordQualificationDecision}
        />
      )}
      {action === 'recovery' && (
        <TargetRecoveryForm
          interruption={interruption}
          saving={saving}
          onCancel={() => onAction(null)}
          onSubmitCommand={commands.recordTargetRecovery}
        />
      )}
      {form && (
        <LaneOperationForm
          key={`${form.operation}-${form.target.kind}`}
          title={form.title}
          description={form.description}
          submitLabel={form.submitLabel}
          defaultOfficial={form.defaultOfficial}
          saving={saving}
          onCancel={() => onAction(null)}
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
      )}
      {interruption.status !== 'VOID' && action === 'entry' && (
        <GenericEntryForm
          interruption={interruption}
          allowFinalization={controls.allowFinalization}
          saving={saving}
          onCancel={() => onAction(null)}
          onSubmitCommand={commands.appendEntry}
        />
      )}

      {interruption.targetRecoveryAssessments.length > 0 && (
        <section className="rounded-[3px] border border-vscode-border bg-vscode-bg p-3">
          <h4 className="text-[13px] font-semibold text-vscode-text">Target recovery evidence</h4>
          <div className="mt-2 space-y-2">
            {interruption.targetRecoveryAssessments.map((assessment) => (
              <div key={assessment.id} className="border-l-2 border-vscode-border pl-3 text-xs leading-5">
                <p className="font-medium text-vscode-text">{assessment.statement}</p>
                <p className="text-vscode-text-muted">
                  Repair completed:{' '}
                  {assessment.repairCompletedAt
                    ? new Date(assessment.repairCompletedAt).toLocaleString()
                    : 'not within the recorded recovery'}{' '}
                  · Reserve move:{' '}
                  {assessment.movedToReserveFiringPoint
                    ? `yes, firing point ${assessment.reserveFiringPointNumber}`
                    : 'no'}
                </p>
                <p className="text-vscode-dimmed">
                  {assessment.officialName} · {new Date(assessment.assessedAt).toLocaleString()}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {interruption.commandBatches.length > 0 && (
        <section className="rounded-[3px] border border-vscode-border bg-vscode-bg p-3">
          <h4 className="text-[13px] font-semibold text-vscode-text">Range command attempts</h4>
          <div className="mt-2 space-y-2">
            {interruption.commandBatches.map((batch) => (
              <div key={batch.id} className="border-l-2 border-vscode-border pl-3 text-xs leading-5">
                <p className={batch.success ? 'font-medium text-vscode-text' : 'font-medium text-vscode-warning'}>
                  {lowerCaseLabel(batch.operation)} ·{' '}
                  {batch.outcomes.filter((outcome) => outcome.status === 'done').length}/{batch.outcomes.length}{' '}
                  acknowledged in this attempt
                </p>
                <p className="text-vscode-text-muted">
                  {batch.outcomes.map((outcome) => `${shortLane(outcome.laneId)}: ${outcome.status}`).join(' · ')}
                </p>
                <p className="text-vscode-dimmed">
                  {batch.officialName} · {new Date(batch.occurredAt).toLocaleString()} · {batch.id.slice(0, 8)}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      <AuditHistory entries={interruption.entries} />
    </div>
  );
}
