// SPDX-License-Identifier: Apache-2.0
import type {
  FiringWindowViolationDto,
  MqttControlSnapshotDto,
  ShotObservationEvidenceDto,
} from '@/shared/ipc/contracts';

import { ObservationReviewsPanel } from '../observation-reviews/ObservationReviewsPanel';
import { Button } from '../shared/common/Button';
import { Card } from '../shared/common/Card';

import { CompetitionEvidencePanel } from './CompetitionEvidencePanel';
import { LastCommand, RunWarnings } from './CompetitionRunFeedback';
import { CompetitionStartReadinessPanel } from './CompetitionStartReadinessPanel';
import { runControlState } from './runControlRules';
import type { CompetitionCommands } from './useCompetitionCommands';
import type { CompetitionSelection } from './useCompetitionSelection';
import { stackedMediumLabelClass } from '../shared/common/formClasses';

type Selection = Pick<
  CompetitionSelection,
  | 'selectedCompetitionId'
  | 'setSelectedCompetitionId'
  | 'activeCompetition'
  | 'displayedCompetitionTiming'
  | 'pendingJoinLaneIds'
  | 'pendingSightingLaneIds'
  | 'canPublishResults'
  | 'selectedJoinedLaneIds'
  | 'selectedJoinLaneIds'
  | 'selectedLeaveLaneIds'
  | 'advanceSeriesSource'
>;
type Commands = Pick<
  CompetitionCommands,
  | 'resultContext'
  | 'changeMembership'
  | 'startSighting'
  | 'startMatch'
  | 'finishCompetition'
  | 'endSighting'
  | 'advanceSeries'
>;

type CompetitionPhase = MqttControlSnapshotDto['competitions'][number]['phase'];

const COMPETITION_PHASE_STEPS: ReadonlyArray<{ label: string; phases: readonly CompetitionPhase[] }> = [
  { label: 'Setup', phases: ['NOT_STARTED'] },
  { label: 'Sighting', phases: ['SIGHTING', 'SIGHTING_COMPLETE'] },
  { label: 'Match', phases: ['MATCH'] },
  { label: 'Complete', phases: ['MATCH_COMPLETE'] },
];

function CompetitionPhases({ phase }: { phase: CompetitionPhase }) {
  const currentPhaseIndex = COMPETITION_PHASE_STEPS.findIndex((step) => step.phases.includes(phase));
  return (
    <ol aria-label="Competition phases" className="mt-4 grid grid-cols-4 border-b border-vscode-border">
      {COMPETITION_PHASE_STEPS.map((step, index) => {
        const completed = currentPhaseIndex > index;
        const current = currentPhaseIndex === index;
        return (
          <li
            key={step.label}
            aria-current={current ? 'step' : undefined}
            className={`flex min-w-0 flex-col gap-0.5 border-t-2 px-2 py-2 ${
              current
                ? 'border-t-vscode-primary bg-vscode-primary/[0.07] text-vscode-text'
                : completed
                  ? 'border-t-vscode-success text-vscode-text-muted'
                  : 'border-t-transparent text-vscode-dimmed'
            }`}
          >
            <span className="truncate text-xs font-medium">{step.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function formatTimerDuration(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} sec`;
}

interface CompetitionRunPanelProps {
  singleOperator: boolean;
  setupPending: boolean;
  selection: Selection;
  commands: Commands;
  snapshot: MqttControlSnapshotDto;
  baseControlsDisabled: boolean;
  firingWindowViolations: FiringWindowViolationDto[];
  shotObservationEvidence: ShotObservationEvidenceDto[];
}
export function CompetitionRunPanel({
  singleOperator,
  setupPending,
  selection,
  commands,
  snapshot,
  baseControlsDisabled,
  firingWindowViolations,
  shotObservationEvidence,
}: CompetitionRunPanelProps) {
  const {
    selectedCompetitionId,
    setSelectedCompetitionId,
    activeCompetition,
    displayedCompetitionTiming,
    pendingJoinLaneIds,
    pendingSightingLaneIds,
    canPublishResults,
    selectedJoinLaneIds,
    selectedLeaveLaneIds,
  } = selection;
  const { resultContext, changeMembership, startSighting, startMatch, finishCompetition, endSighting, advanceSeries } =
    commands;
  const { lanes } = snapshot;
  const controls = runControlState(selection, { baseControlsDisabled, setupPending });
  return (
    <Card className={`min-w-0 self-start lg:col-start-2 lg:row-start-1 ${singleOperator ? '' : 'lg:sticky lg:top-4'}`}>
      <div className="mb-4">
        <h3 className="text-sm font-semibold text-vscode-text">Run control</h3>
        <p className="mt-0.5 text-xs text-vscode-text-muted">
          {activeCompetition
            ? `${activeCompetition.competitionTypeId} · ${activeCompetition.laneIds.length} Lanes · ${activeCompetition.phase.replaceAll('_', ' ')}`
            : 'No active competition'}
        </p>
      </div>
      <label className={stackedMediumLabelClass}>
        Selected competition
        <select
          aria-label="Selected competition"
          value={selectedCompetitionId ?? ''}
          onChange={(event) => setSelectedCompetitionId(event.target.value || null)}
          className="min-h-9 w-full rounded-[3px] border border-vscode-border bg-vscode-input px-2.5 py-1.5 text-[13px] text-vscode-text"
        >
          <option value="">No competition</option>
          {snapshot.competitions.map((competition) => (
            <option key={competition.competitionId} value={competition.competitionId}>
              {competition.competitionTypeId} · {competition.phase} · {competition.laneIds.length} Lanes ·{' '}
              {competition.competitionId.slice(0, 8)}
            </option>
          ))}
        </select>
      </label>

      {!activeCompetition && (
        <p className="mt-3 border-l-2 border-vscode-border pl-3 text-xs leading-5 text-vscode-text-muted">
          {singleOperator
            ? 'Prepare a saved relay or expand Lane status & manual setup to create a competition.'
            : 'Select Lanes and create a competition to enable run controls.'}
        </p>
      )}

      {activeCompetition && (
        <>
          <CompetitionPhases phase={activeCompetition.phase} />

          <div className="mt-4 border-t border-vscode-border pt-3">
            <details open={!singleOperator || pendingJoinLaneIds.length > 0}>
              <summary className="mb-2 cursor-pointer text-xs font-semibold text-vscode-text-muted">
                Lane membership
              </summary>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1 [&>button]:w-full">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!controls.canJoin}
                  onClick={() => void changeMembership('join', selectedJoinLaneIds)}
                >
                  Join selected Lanes
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!controls.canLeave}
                  onClick={() => void changeMembership('leave', selectedLeaveLaneIds)}
                >
                  Remove selected Lanes
                </Button>
              </div>
            </details>
            {!controls.retryCleanup && (
              <CompetitionStartReadinessPanel
                compact={singleOperator}
                key={`${activeCompetition.competitionId}:${activeCompetition.phase}`}
                competitionId={activeCompetition.competitionId}
                phase={['NOT_STARTED', 'SIGHTING'].includes(activeCompetition.phase) ? 'SIGHTING' : 'MATCH'}
              />
            )}
            <p className="mb-2 mt-4 text-[11px] font-semibold text-vscode-text-muted">Course of fire</p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1 [&>button]:w-full">
              <Button size="sm" disabled={!controls.canStartSighting} onClick={() => void startSighting()}>
                {controls.retrySighting
                  ? `Retry sighting for pending Lanes (${pendingSightingLaneIds.length})`
                  : `Start sighting (${formatTimerDuration(displayedCompetitionTiming.preparationAndSightingSeconds)})`}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!controls.canEndSighting}
                onClick={() => void endSighting()}
              >
                End sighting
              </Button>
              <Button size="sm" disabled={!controls.canStartMatch} onClick={() => void startMatch()}>
                {displayedCompetitionTiming.matchSeconds === null
                  ? 'Enter timed-target match'
                  : `Start match (${formatTimerDuration(displayedCompetitionTiming.matchSeconds)})`}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!controls.canAdvanceSeries}
                onClick={() => void advanceSeries()}
              >
                Next series
              </Button>
            </div>
          </div>

          <div className="mt-4 border-t border-vscode-border pt-3">
            <Button
              variant="danger"
              size="sm"
              className="w-full"
              disabled={!controls.canFinish}
              onClick={() => void finishCompetition()}
            >
              {controls.retryCleanup ? 'Retry cleanup' : 'Finish competition'}
            </Button>
          </div>
        </>
      )}

      <RunWarnings
        setupPending={setupPending}
        pendingJoins={pendingJoinLaneIds.length}
        activeCompetition={activeCompetition}
        hasResultContext={Boolean(resultContext)}
        canPublishResults={canPublishResults}
      />

      <details open={!singleOperator}>
        <summary className="mt-4 cursor-pointer text-xs font-semibold text-vscode-text-muted">
          Observations & evidence
        </summary>
        {activeCompetition && (
          <ObservationReviewsPanel
            key={activeCompetition.competitionId}
            competitionId={activeCompetition.competitionId}
          />
        )}

        <CompetitionEvidencePanel
          lanes={lanes}
          firingWindowViolations={firingWindowViolations}
          shotObservationEvidence={shotObservationEvidence}
        />
      </details>
      {snapshot.lastCommand && <LastCommand command={snapshot.lastCommand} singleOperator={singleOperator} />}
    </Card>
  );
}
