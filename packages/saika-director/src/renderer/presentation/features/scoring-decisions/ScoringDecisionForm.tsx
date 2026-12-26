// SPDX-License-Identifier: Apache-2.0
import type { FormEvent } from 'react';

import { Button } from '../shared/common/Button';
import { fullWidthInputClass } from '../shared/common/formClasses';
import {
  DECISION_OPTIONS,
  decisionTargets,
  type AddDecisionType,
  type DeductionPolicy,
  type ScoringDecisionDraft,
} from './scoringDecisionDraft';

/** The official decision to append: its kind, its target and its attribution. */
export function ScoringDecisionForm({
  draft,
  aggregateDeductions,
  busy,
  onChange,
  onPolicyChange,
  onSubmit,
}: {
  draft: ScoringDecisionDraft;
  /** Whether series and result total deductions are offered; they are not while the result is in progress. */
  aggregateDeductions: boolean;
  busy: boolean;
  onChange: (change: Partial<ScoringDecisionDraft>) => void;
  onPolicyChange: (policy: DeductionPolicy) => void;
  onSubmit: (event: FormEvent) => void;
}) {
  const { showSeries, showShot } = decisionTargets(draft.type, draft.policy);
  return (
    <form onSubmit={onSubmit} className="space-y-3" aria-label="Add scoring decision">
      <h3 className="text-[13px] font-semibold text-vscode-text">Append official decision</h3>
      <p className="border-l-2 border-vscode-border pl-2 text-xs text-vscode-text-muted">
        Record DSQ, DQB, and AD-DSQ in Championship athlete identity and sanctions so every required phase or event is
        covered.
      </p>
      <label className="block text-xs text-vscode-text-muted">
        Decision
        <select
          className={`${fullWidthInputClass} mt-1`}
          value={draft.type}
          onChange={(event) => onChange({ type: event.target.value as AddDecisionType })}
        >
          {DECISION_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      {draft.type === 'DEDUCTION' && (
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs text-vscode-text-muted">
            Application
            <select
              className={`${fullWidthInputClass} mt-1`}
              value={draft.policy}
              onChange={(event) => onPolicyChange(event.target.value as DeductionPolicy)}
            >
              <option value="LOWEST_SHOT_IN_SERIES">Lowest shot in selected series</option>
              <option value="SPECIFIC_SHOT">Specific shot</option>
              {aggregateDeductions && (
                <>
                  <option value="SERIES_TOTAL">Series total</option>
                  <option value="RESULT_TOTAL">Result total</option>
                </>
              )}
            </select>
          </label>
          <label className="text-xs text-vscode-text-muted">
            Points
            <input
              className={`${fullWidthInputClass} mt-1`}
              type="number"
              min="0.1"
              step="0.1"
              required
              value={draft.points}
              onChange={(event) => onChange({ points: event.target.value })}
            />
          </label>
        </div>
      )}

      {(showSeries || showShot) && (
        <div className="grid grid-cols-2 gap-3">
          {showSeries && (
            <label className="text-xs text-vscode-text-muted">
              Series #
              <input
                className={`${fullWidthInputClass} mt-1`}
                type="number"
                min="1"
                required
                value={draft.seriesNumber}
                onChange={(event) => onChange({ seriesNumber: event.target.value })}
              />
            </label>
          )}
          {showShot && (
            <label className="text-xs text-vscode-text-muted">
              Absolute shot #
              <input
                className={`${fullWidthInputClass} mt-1`}
                type="number"
                min="1"
                required
                value={draft.shotNumber}
                onChange={(event) => onChange({ shotNumber: event.target.value })}
              />
            </label>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs text-vscode-text-muted">
          ISSF rule reference
          <input
            className={`${fullWidthInputClass} mt-1`}
            required
            value={draft.ruleReference}
            onChange={(event) => onChange({ ruleReference: event.target.value })}
          />
        </label>
        <label className="text-xs text-vscode-text-muted">
          Incident report #
          <input
            className={`${fullWidthInputClass} mt-1`}
            value={draft.incidentReportNumber}
            onChange={(event) => onChange({ incidentReportNumber: event.target.value })}
          />
        </label>
      </div>
      <label className="block text-xs text-vscode-text-muted">
        Public result-list remark
        <textarea
          className={`${fullWidthInputClass} mt-1 min-h-16 resize-y`}
          required
          value={draft.publicRemark}
          onChange={(event) => onChange({ publicRemark: event.target.value })}
        />
      </label>
      <label className="block text-xs text-vscode-text-muted">
        Internal note
        <textarea
          className={`${fullWidthInputClass} mt-1 min-h-12 resize-y`}
          value={draft.internalNote}
          onChange={(event) => onChange({ internalNote: event.target.value })}
        />
      </label>
      <label className="block text-xs text-vscode-text-muted">
        Official / jury member
        <input
          className={`${fullWidthInputClass} mt-1`}
          required
          value={draft.officialName}
          onChange={(event) => onChange({ officialName: event.target.value })}
        />
      </label>
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? 'Saving…' : 'Append decision'}
        </Button>
      </div>
    </form>
  );
}
