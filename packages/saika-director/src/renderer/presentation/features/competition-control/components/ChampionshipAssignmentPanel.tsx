// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo } from 'react';

import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';

import { Button } from '../../shared/common/Button';
import { Card } from '../../shared/common/Card';
import { buildFiringPointAssignmentPlan, type FiringPointAssignmentPlan } from '../assignmentPlanning';
import {
  asSupportedLaneCompetitionType,
  type SupportedLaneCompetitionType,
} from '../../shared/competition/supportedCompetitionTypes';
import { stackedMediumLabelClass } from '../../shared/common/formClasses';
import { useChampionshipAssignment, type ChampionshipResultContext } from '../useChampionshipAssignment';

interface ChampionshipAssignmentPanelProps {
  activeCompetitionTypeId: string | null;
  lanes: DirectorLaneSnapshotDto[];
  disabled: boolean;
  onCompetitionTypeChange: (competitionTypeId: SupportedLaneCompetitionType) => void;
  onApply: (plan: FiringPointAssignmentPlan, resultContext: ChampionshipResultContext) => Promise<void>;
}

function formatFiringPoints(firingPointNumbers: number[]): string {
  return firingPointNumbers.map((number) => `firing point ${number}`).join(', ');
}

export function ChampionshipAssignmentPanel({
  activeCompetitionTypeId,
  lanes,
  disabled,
  onCompetitionTypeChange,
  onApply,
}: ChampionshipAssignmentPanelProps) {
  const {
    championships,
    selectedChampionship,
    selectedChampionshipId,
    selectedEventId,
    selectedEvent,
    participants,
    firingPointAssignments,
    relayNumbers,
    selectedRelay,
    loadingSelection,
    chooseChampionship,
    chooseEvent,
    chooseRelay,
  } = useChampionshipAssignment();
  const selectedCompetitionType = asSupportedLaneCompetitionType(selectedEvent?.eventType);

  useEffect(() => {
    if (activeCompetitionTypeId === null && selectedCompetitionType !== null) {
      onCompetitionTypeChange(selectedCompetitionType);
    }
  }, [activeCompetitionTypeId, onCompetitionTypeChange, selectedCompetitionType]);

  const assignmentPlan = useMemo(
    () =>
      selectedRelay === null
        ? null
        : buildFiringPointAssignmentPlan({
            relayNumber: selectedRelay,
            assignments: firingPointAssignments,
            participants,
            lanes,
          }),
    [firingPointAssignments, lanes, participants, selectedRelay],
  );

  const competitionTypeMismatch =
    activeCompetitionTypeId !== null &&
    selectedCompetitionType !== null &&
    activeCompetitionTypeId !== selectedCompetitionType;
  const applyDisabled =
    disabled ||
    loadingSelection ||
    activeCompetitionTypeId === null ||
    selectedCompetitionType === null ||
    competitionTypeMismatch ||
    assignmentPlan === null ||
    assignmentPlan.assignments.length === 0;

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-vscode-text">Championship assignment</h3>
          <p className="mt-0.5 text-xs text-vscode-text-muted">Load athletes from a saved relay.</p>
        </div>
        <Button
          size="sm"
          disabled={applyDisabled}
          onClick={() => {
            if (assignmentPlan && selectedEventId && selectedRelay !== null) {
              void onApply(assignmentPlan, { eventId: selectedEventId, relayNumber: selectedRelay });
            }
          }}
        >
          Apply assignments
        </Button>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <label className={stackedMediumLabelClass}>
          Championship
          <select
            value={selectedChampionshipId}
            disabled={loadingSelection}
            onChange={(event) => void chooseChampionship(event.target.value)}
            className="min-h-8 rounded-[3px] border border-vscode-border bg-vscode-input px-2.5 py-1 text-[13px] text-vscode-text disabled:opacity-50"
          >
            <option value="">Select a championship</option>
            {championships.map((championship) => (
              <option key={championship.id} value={championship.id}>
                {championship.name}
              </option>
            ))}
          </select>
        </label>

        <label className={stackedMediumLabelClass}>
          Event
          <select
            value={selectedEventId ?? ''}
            disabled={loadingSelection || selectedChampionship === null}
            onChange={(event) => void chooseEvent(event.target.value)}
            className="min-h-8 rounded-[3px] border border-vscode-border bg-vscode-input px-2.5 py-1 text-[13px] text-vscode-text disabled:opacity-50"
          >
            <option value="">Select an event</option>
            {selectedChampionship?.events.map((event) => (
              <option key={event.id} value={event.id}>
                {event.name} ({event.eventType})
              </option>
            ))}
          </select>
        </label>

        <label className={stackedMediumLabelClass}>
          Relay
          <select
            value={selectedRelay ?? ''}
            disabled={loadingSelection || relayNumbers.length === 0}
            onChange={(event) => chooseRelay(event.target.value ? Number(event.target.value) : null)}
            className="min-h-8 rounded-[3px] border border-vscode-border bg-vscode-input px-2.5 py-1 text-[13px] text-vscode-text disabled:opacity-50"
          >
            <option value="">Select a relay</option>
            {relayNumbers.map((relayNumber) => (
              <option key={relayNumber} value={relayNumber}>
                Relay {relayNumber}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="mt-3 space-y-1 border-t border-vscode-border pt-2.5 text-xs" aria-live="polite">
        {activeCompetitionTypeId === null ? (
          <p className="text-vscode-text-muted">Create or select a competition before applying an assignment.</p>
        ) : championships.length === 0 ? (
          <p className="text-vscode-text-muted">No saved championship assignments.</p>
        ) : null}
        {selectedEvent && selectedCompetitionType === null && (
          <p className="text-vscode-warning">This event type is not supported by the current Lane control.</p>
        )}
        {competitionTypeMismatch && (
          <p className="text-vscode-warning">
            The selected event ({selectedCompetitionType}) does not match the active competition (
            {activeCompetitionTypeId}).
          </p>
        )}
        {assignmentPlan && (
          <>
            <p className="text-vscode-text">
              Relay {assignmentPlan.relayNumber}: {assignmentPlan.assignments.length}/{assignmentPlan.totalAssignments}{' '}
              assignments can be applied.
            </p>
            <p className="text-vscode-dimmed">Start numbers use the one-based participant-list order.</p>
            {assignmentPlan.missingLaneFiringPointNumbers.length > 0 && (
              <p className="text-vscode-warning">
                Missing Lanes: {formatFiringPoints(assignmentPlan.missingLaneFiringPointNumbers)}
              </p>
            )}
            {assignmentPlan.ambiguousLaneFiringPointNumbers.length > 0 && (
              <p className="text-vscode-warning">
                Duplicate Lanes: {formatFiringPoints(assignmentPlan.ambiguousLaneFiringPointNumbers)}
              </p>
            )}
            {assignmentPlan.duplicateAssignmentFiringPointNumbers.length > 0 && (
              <p className="text-vscode-warning">
                Duplicate assignments: {formatFiringPoints(assignmentPlan.duplicateAssignmentFiringPointNumbers)}
              </p>
            )}
            {assignmentPlan.missingParticipantIds.length > 0 && (
              <p className="text-vscode-warning">Some assignments reference missing participants.</p>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
