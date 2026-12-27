// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import type { QualificationTimedTargetRecoveryDecisionDto } from '@/shared/ipc/contracts';

import { spacedPanelClass } from '../shared/common/formClasses';

import { CaseField, caseInputClass } from '../shared/cases/CaseFields';

import { FormButtons } from './InterruptionFields';
import { OfficialDecisionFields, useOfficialDecision } from './OfficialDecisionFields';
import { authorizedRecoveryFrom, qualificationRecoveryInput } from './qualificationRecoveryInput';
import { type FormProps } from './interruptionPresentationTypes';
import { lowerCaseLabel } from '@/renderer/presentation/formatters/enumLabel';

export function QualificationRecoveryDecisionHistory({
  decisions,
}: {
  decisions: readonly QualificationTimedTargetRecoveryDecisionDto[];
}) {
  return (
    <section className="rounded-[3px] border border-vscode-border bg-vscode-bg p-3">
      <h4 className="text-[13px] font-semibold text-vscode-text">Official 25m recovery decisions</h4>
      <div className="mt-2 space-y-2">
        {decisions.map((decision, index) => (
          <div key={decision.id} className="border-l-2 border-vscode-border pl-3 text-xs leading-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-vscode-text">
                Decision {index + 1} · {decision.officialName}
              </span>
              <span className={decision.followsRecommendation ? 'text-vscode-success' : 'text-vscode-warning'}>
                {decision.followsRecommendation ? 'Matches recommendation' : 'Official variance'}
              </span>
            </div>
            <p className="text-vscode-text-muted">
              {decision.authorizedRecovery.extraSightingSeriesShots} extra sighting shots ·{' '}
              {decision.authorizedRecovery.minimumPauseAfterSightingSeconds ?? 0}s pause ·{' '}
              {lowerCaseLabel(decision.authorizedRecovery.seriesRecovery.treatment)} ·{' '}
              {decision.authorizedRecovery.seriesRecovery.shotsToFire} recovery shots
            </p>
            <p className="whitespace-pre-wrap text-vscode-text">{decision.statement}</p>
            <p className="text-vscode-dimmed">
              {decision.ruleReference} · {decision.incidentReportReference} ·{' '}
              {new Date(decision.decidedAt).toLocaleString()} · {decision.id.slice(0, 8)}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

export function QualificationRecoveryDecisionForm({
  interruption,
  saving,
  onCancel,
  onSubmitCommand,
}: FormProps<'recordQualificationDecision'>) {
  const recommendation = interruption.recommendation;
  if (recommendation?.type !== 'QUALIFICATION_TIMED_TARGET') {
    throw new Error('Qualification timed-target recommendation is unavailable');
  }
  const latest = interruption.qualificationTimedTargetRecoveryDecisions.at(-1) ?? null;
  const suggested = latest?.authorizedRecovery ?? recommendation;
  const [recovery, setRecovery] = useState(() => qualificationRecoveryInput(suggested));
  const { treatment, completionMode } = recovery;
  const [decision, setDecision] = useOfficialDecision(recommendation.ruleReferences.join('; '));
  const [confirmed, setConfirmed] = useState(false);

  return (
    <form
      className={spacedPanelClass}
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmitCommand({
          id: crypto.randomUUID(),
          caseId: interruption.id,
          ...(latest ? { supersedesDecisionId: latest.id } : {}),
          authorizedRecovery: authorizedRecoveryFrom(recovery, suggested),
          ...decision,
          decidedAt: new Date().toISOString(),
        }).then((succeeded) => {
          if (succeeded) onCancel();
        });
      }}
    >
      <h4 className="text-[13px] font-semibold text-vscode-text">
        {latest ? 'Supersede official 25m recovery decision' : 'Record official 25m recovery decision'}
      </h4>
      <p className="text-xs leading-5 text-vscode-warning">
        Check the suggested values before saving. Changes are recorded as an official deviation. Saving does not operate
        a Lane or change a score.
      </p>
      <OfficialDecisionFields value={decision} onChange={setDecision} statementRows={3}>
        <CaseField label="Extra sighting series shots">
          <input
            required
            type="number"
            min={0}
            step={1}
            value={recovery.extraSightingShots}
            onChange={(event) => setRecovery({ ...recovery, extraSightingShots: event.target.value })}
            className={caseInputClass}
          />
        </CaseField>
        <CaseField label="Pause after sighting (seconds)">
          <input
            type="number"
            min="0"
            step="1"
            value={recovery.sightingPauseSeconds}
            onChange={(event) => setRecovery({ ...recovery, sightingPauseSeconds: event.target.value })}
            className={caseInputClass}
            required
          />
        </CaseField>
        <CaseField label="Series treatment">
          <select
            value={treatment}
            onChange={(event) => setRecovery({ ...recovery, treatment: event.target.value as typeof treatment })}
            className={caseInputClass}
          >
            <option value="KEEP_RECORDED_SERIES">Keep recorded series</option>
            <option value="ANNUL_AND_REPEAT">Annul and repeat</option>
            <option value="COMPLETE_REMAINING_SHOTS">Complete remaining shots</option>
          </select>
        </CaseField>
        {treatment !== 'KEEP_RECORDED_SERIES' && (
          <CaseField label="Authorized recovery shots">
            <input
              required
              type="number"
              min={treatment === 'ANNUL_AND_REPEAT' ? 1 : 0}
              step={1}
              value={recovery.shotsToFire}
              onChange={(event) => setRecovery({ ...recovery, shotsToFire: event.target.value })}
              className={caseInputClass}
            />
          </CaseField>
        )}
        {treatment === 'COMPLETE_REMAINING_SHOTS' && (
          <CaseField label="Completion timing">
            <select
              value={completionMode}
              onChange={(event) =>
                setRecovery({ ...recovery, completionMode: event.target.value as typeof completionMode })
              }
              className={caseInputClass}
            >
              <option value="SECONDS_PER_SHOT">Seconds per shot</option>
              <option value="FIRST_EXPOSURE_OF_NEXT_SERIES">First exposure of next series</option>
            </select>
          </CaseField>
        )}
        {treatment === 'COMPLETE_REMAINING_SHOTS' && completionMode === 'SECONDS_PER_SHOT' && (
          <CaseField label="Seconds per shot">
            <input
              required
              type="number"
              min={1}
              step={1}
              value={recovery.secondsPerShot}
              onChange={(event) => setRecovery({ ...recovery, secondsPerShot: event.target.value })}
              className={caseInputClass}
            />
          </CaseField>
        )}
      </OfficialDecisionFields>
      <label className="flex items-start gap-2 text-xs text-vscode-warning">
        <input
          required
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
          className="mt-0.5"
        />
        I confirm this is an official recovery decision, not an automatic Rule Pack action.
      </label>
      <FormButtons
        saving={saving}
        submitDisabled={!confirmed}
        submitLabel={latest ? 'Supersede decision' : 'Record recovery decision'}
        onCancel={onCancel}
      />
    </form>
  );
}
