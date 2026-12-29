// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo } from 'react';
import { useNavigationStore } from '@/renderer/presentation/stores/ui/navigation.store';
import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';

import { Button } from '../../shared/common/Button';
import { Card } from '../../shared/common/Card';
import { buildFiringPointAssignmentPlan, type FiringPointAssignmentPlan } from '../assignmentPlanning';
import {
  asSupportedLaneCompetitionType,
  type SupportedLaneCompetitionType,
} from '../../shared/competition/supportedCompetitionTypes';
import { useChampionshipAssignment, type ChampionshipResultContext } from '../useChampionshipAssignment';
import { AssignmentPlanSummary } from './AssignmentPlanSummary';
import { RelaySelectionFields } from './RelaySelectionFields';
import { RelaySetupPreview, type RelaySetupOptions } from './RelaySetupPreview';

interface ChampionshipAssignmentPanelProps {
  activeCompetitionTypeId: string | null;
  lanes: DirectorLaneSnapshotDto[];
  disabled: boolean;
  onCompetitionTypeChange: (competitionTypeId: SupportedLaneCompetitionType) => void;
  setup?: RelaySetupOptions;
  onApply: (plan: FiringPointAssignmentPlan, resultContext: ChampionshipResultContext) => Promise<void>;
}

function assignmentHint(setup: RelaySetupOptions | undefined, active: string | null, noChampionships: boolean) {
  if (setup) {
    return setup.pending
      ? 'Setup incomplete. Check Lane status and retry with the original relay.'
      : 'Select a saved individual qualification relay. For other events, use manual Lane setup.';
  }
  if (active === null) return 'Create or select a competition before applying an assignment.';
  return noChampionships ? 'No saved championship assignments.' : null;
}

interface AssignmentActionProps {
  selection: ReturnType<typeof useChampionshipAssignment>;
  setup: RelaySetupOptions | undefined;
  locked: boolean;
  plan: FiringPointAssignmentPlan | null;
  applyDisabled: boolean;
  onApply: ChampionshipAssignmentPanelProps['onApply'];
}

function AssignmentAction({ selection, setup, locked, plan, applyDisabled, onApply }: AssignmentActionProps) {
  const openEventResults = useNavigationStore((state) => state.openEventResults);
  const { selectedEvent, selectedEventId, selectedRelay, restoreRelay } = selection;
  if (!setup) {
    return (
      <Button
        size="sm"
        disabled={locked || applyDisabled || !plan || plan.assignments.length === 0}
        onClick={() => {
          if (plan && selectedEventId && selectedRelay !== null) {
            void onApply(plan, { eventId: selectedEventId, relayNumber: selectedRelay });
          }
        }}
      >
        Apply assignments
      </Button>
    );
  }

  const { pending } = setup;
  if (pending) {
    return (
      <Button size="sm" variant="secondary" disabled={locked} onClick={() => void restoreRelay(pending)}>
        Reload pending relay {pending.relayNumber}
      </Button>
    );
  }

  if (!selectedEvent) return null;
  return (
    <Button variant="secondary" size="sm" disabled={locked} onClick={() => openEventResults(selectedEvent.id)}>
      View event results
    </Button>
  );
}

export function ChampionshipAssignmentPanel({
  activeCompetitionTypeId,
  lanes,
  disabled,
  onCompetitionTypeChange,
  onApply,
  setup,
}: ChampionshipAssignmentPanelProps) {
  const selection = useChampionshipAssignment();
  const {
    championships,
    selectedChampionshipId,
    selectedEventId,
    selectedEvent,
    participants,
    firingPointAssignments,
    selectedRelay,
    loadingSelection,
  } = selection;
  const selectedCompetitionType = asSupportedLaneCompetitionType(selectedEvent?.eventType);

  useEffect(() => {
    if (activeCompetitionTypeId === null && selectedCompetitionType !== null) {
      onCompetitionTypeChange(selectedCompetitionType);
    }
  }, [activeCompetitionTypeId, onCompetitionTypeChange, selectedCompetitionType]);

  const availableLanes = setup?.snapshot.lanes ?? lanes;
  const assignmentPlan = useMemo(
    () =>
      selectedRelay === null
        ? null
        : buildFiringPointAssignmentPlan({
            relayNumber: selectedRelay,
            assignments: firingPointAssignments,
            participants,
            lanes: availableLanes,
          }),
    [firingPointAssignments, availableLanes, participants, selectedRelay],
  );

  const hint = assignmentHint(setup, activeCompetitionTypeId, championships.length === 0);
  const selectionLocked = loadingSelection || Boolean(setup?.busy);
  const competitionTypeMismatch =
    activeCompetitionTypeId !== null &&
    selectedCompetitionType !== null &&
    activeCompetitionTypeId !== selectedCompetitionType;

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-vscode-text">Championship assignment</h3>
          <p className="mt-0.5 text-xs text-vscode-text-muted">Load athletes from a saved relay.</p>
        </div>
        <AssignmentAction
          selection={selection}
          setup={setup}
          locked={selectionLocked}
          plan={assignmentPlan}
          applyDisabled={
            disabled || activeCompetitionTypeId === null || activeCompetitionTypeId !== selectedCompetitionType
          }
          onApply={onApply}
        />
      </div>

      <RelaySelectionFields selection={selection} locked={selectionLocked} />

      <div className="mt-3 space-y-1 border-t border-vscode-border pt-2.5 text-xs" aria-live="polite">
        {hint && <p className="text-vscode-text-muted">{hint}</p>}
        {selectedEvent && selectedCompetitionType === null && (
          <p className="text-vscode-warning">This event type is not supported by the current Lane control.</p>
        )}
        {competitionTypeMismatch && (
          <p className="text-vscode-warning">
            The selected event ({selectedCompetitionType}) does not match the active competition (
            {activeCompetitionTypeId}).
          </p>
        )}
        {assignmentPlan && <AssignmentPlanSummary plan={assignmentPlan} forSetup={Boolean(setup)} />}
      </div>
      {setup && !loadingSelection && selectedEventId && selectedCompetitionType && assignmentPlan && (
        <RelaySetupPreview
          relay={{
            championshipId: selectedChampionshipId,
            eventId: selectedEventId,
            competitionTypeId: selectedCompetitionType,
            plan: assignmentPlan,
            competitionId: setup.competitionId,
          }}
          participants={participants}
          setup={setup}
        />
      )}
    </Card>
  );
}
