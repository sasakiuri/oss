// SPDX-License-Identifier: Apache-2.0
import { LoaderCircle, RefreshCw } from 'lucide-react';

import { useNavigationStore } from '@/renderer/presentation/stores/ui/navigation.store';

import { SafetyStopPanel } from '../range-safety';
import { Button } from '../shared/common/Button';
import { PageHeader } from '../shared/layout/PageHeader';

import { CompetitionStartPanels } from './CompetitionStartPanels';
import { CompetitionFinalPanels } from './CompetitionFinalPanels';
import { CompetitionIncidentPanels } from './CompetitionIncidentPanels';
import { SingleOperatorStatus, RelayMonitor } from './SingleOperatorStatus';
import { CompetitionRunPanel } from './CompetitionRunPanel';
import { ChampionshipAssignmentPanel } from './components/ChampionshipAssignmentPanel';
import { LaneAttentionSignals } from './LaneAttentionSignals';
import { LaneManagementPanel } from './LaneManagementPanel';
import { TimedTargetControlPanel } from './TimedTargetControlPanel';
import { useCompetitionCommands } from './useCompetitionCommands';
import { useCompetitionEvidence } from './useCompetitionEvidence';
import { useCompetitionSelection } from './useCompetitionSelection';
import { useMqttControlSnapshot } from './useMqttControlSnapshot';

function formatActionName(action: string): string {
  return action.replaceAll('-', ' ');
}

export function CompetitionControlScreen() {
  const setActiveScreen = useNavigationStore((state) => state.setActiveScreen);
  const { snapshot, refresh } = useMqttControlSnapshot();
  const selection = useCompetitionSelection(snapshot);
  const {
    selectedCompetitionId,
    singleOperator,
    setSingleOperator,
    pending,
    setCompetitionTypeId,
    activeCompetition,
    activeCompetitionTiming,
    activeCompetitionDefinition,
    assignmentEditingAllowed,
    competitionLanes,
  } = selection;
  const { firingWindowViolations, shotObservationEvidence } = useCompetitionEvidence(selectedCompetitionId);
  const commands = useCompetitionCommands({ selection, refresh });
  const {
    busyAction,
    resultContext,
    applyChampionshipAssignments,
    startTimedTarget,
    recordTimedTargetUnload,
    cancelTimedTarget,
  } = commands;
  const baseControlsDisabled =
    busyAction !== null || !snapshot.connected || !activeCompetition || activeCompetitionTiming === null;
  return (
    <div className="min-h-full">
      <PageHeader
        title="Competition Control"
        actions={
          <>
            <span
              role="status"
              className={`inline-flex items-center gap-1.5 text-[13px] ${
                snapshot.connected ? 'text-vscode-success' : 'text-vscode-error'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${snapshot.connected ? 'bg-vscode-success' : 'bg-vscode-error'}`}
              />
              {snapshot.connected ? 'Connected' : 'Disconnected'}
            </span>
            {busyAction && (
              <span className="inline-flex items-center gap-1.5 text-xs text-vscode-text-muted">
                <LoaderCircle size={13} aria-hidden="true" className="animate-spin" />
                <span className="capitalize">{formatActionName(busyAction)}…</span>
              </span>
            )}
            <label className="flex items-center gap-2 rounded border border-vscode-border px-3 py-1.5 text-[13px]">
              <input
                type="checkbox"
                checked={singleOperator}
                disabled={busyAction !== null}
                onChange={(event) => setSingleOperator(event.target.checked)}
                className="h-4 w-4 accent-vscode-primary"
              />
              Single operator
            </label>
            <Button variant="secondary" size="sm" disabled={busyAction !== null} onClick={() => void refresh()}>
              <RefreshCw size={14} aria-hidden="true" />
              Refresh
            </Button>
          </>
        }
      />

      <div className="p-5">
        <SafetyStopPanel
          compact={singleOperator}
          status={<SingleOperatorStatus snapshot={snapshot} selection={selection} context={resultContext} />}
          connected={snapshot.connected}
          lanes={snapshot.lanes}
          targetLaneIds={snapshot.lanes.map((lane) => lane.laneId)}
        />
        <div id="lane-alerts" className="scroll-mt-32" tabIndex={-1}>
          <LaneAttentionSignals lanes={snapshot.lanes} />
        </div>
        <details className={singleOperator ? 'operation-section my-3' : ''} open={!singleOperator}>
          <summary hidden={!singleOperator}>Lane status & manual setup ({snapshot.lanes.length})</summary>
          <LaneManagementPanel
            selection={selection}
            commands={commands}
            lanes={snapshot.lanes}
            connected={snapshot.connected}
            baseControlsDisabled={baseControlsDisabled}
            onOpenNetworkSettings={() => setActiveScreen('settings')}
          />
        </details>
        <div
          id="run-control"
          tabIndex={-1}
          className="scroll-mt-32 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]"
        >
          <CompetitionRunPanel
            singleOperator={singleOperator}
            setupPending={Boolean(pending)}
            selection={selection}
            commands={commands}
            snapshot={snapshot}
            baseControlsDisabled={baseControlsDisabled}
            firingWindowViolations={firingWindowViolations}
            shotObservationEvidence={shotObservationEvidence}
          />
          <div className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-1">
            {singleOperator && activeCompetition && (
              <RelayMonitor snapshot={snapshot} selection={selection} context={resultContext} />
            )}
            <details open={!singleOperator || !resultContext}>
              <summary
                className="cursor-pointer text-[13px] font-medium text-vscode-text-muted"
                hidden={!singleOperator || !resultContext}
              >
                Review championship assignment
              </summary>
              <ChampionshipAssignmentPanel
                setup={
                  pending || (singleOperator && !activeCompetition)
                    ? {
                        snapshot,
                        pending,
                        competitionId: activeCompetition?.competitionId ?? null,
                        busy: busyAction !== null,
                        prepare: commands.prepareRelay,
                      }
                    : undefined
                }
                activeCompetitionTypeId={activeCompetition?.competitionTypeId ?? null}
                lanes={competitionLanes}
                disabled={baseControlsDisabled || !assignmentEditingAllowed}
                onCompetitionTypeChange={setCompetitionTypeId}
                onApply={applyChampionshipAssignments}
              />
            </details>
            <CompetitionStartPanels selection={selection} resultContext={resultContext} compact={singleOperator} />
            {activeCompetition && activeCompetitionDefinition?.timedTarget && (
              <TimedTargetControlPanel
                key={`timed-target:${activeCompetition.competitionId}`}
                definition={activeCompetitionDefinition}
                phase={activeCompetition.phase}
                lanes={competitionLanes}
                connected={snapshot.connected}
                disabled={baseControlsDisabled}
                onStart={startTimedTarget}
                onCancel={cancelTimedTarget}
                onRecordUnload={recordTimedTargetUnload}
              />
            )}

            <CompetitionFinalPanels
              selection={selection}
              resultContext={resultContext}
              baseControlsDisabled={baseControlsDisabled}
            />
            <CompetitionIncidentPanels
              selection={selection}
              commands={commands}
              baseControlsDisabled={baseControlsDisabled}
              lanes={snapshot.lanes}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
