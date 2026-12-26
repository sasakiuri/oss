import { Save } from 'lucide-react';
import type { FiringPointAssignmentDto, ParticipantDto } from '@/shared/ipc/contracts';
import { supportsLocalAssignment } from '../../shared/competition/supportedCompetitionTypes';
import { Button } from '../../shared/common/Button';
import { SquaddingPanel } from '../../squadding/SquaddingPanel';
import { StartListPanel } from '../../start-lists/StartListPanel';
import { resizeGrid, type AssignmentRow } from '../assignmentGrid';
import { useFiringPointAssignmentEditor } from '../useFiringPointAssignmentEditor';
import { AssignmentGrid } from './AssignmentGrid';
import { ParticipantPool } from './ParticipantPool';
import { ConfigBar } from './ConfigBar';

interface FiringPointAssignmentEditorProps {
  assignments: FiringPointAssignmentDto[];
  participants: ParticipantDto[];
  onSave: (assignments: AssignmentRow[]) => Promise<boolean>;
  eventId?: string;
  competitionTypeId?: string;
  round?: 'Elimination' | 'Qualification' | 'Final' | 'Individual';
  onAssignmentsApplied?: () => Promise<void>;
}

export function FiringPointAssignmentEditor({
  assignments,
  participants,
  onSave,
  eventId,
  competitionTypeId,
  round,
  onAssignmentsApplied,
}: FiringPointAssignmentEditorProps) {
  const {
    gridState,
    drag,
    isDirty,
    isSaving,
    conflict,
    reload,
    edit,
    save,
    plan,
    fill,
    beforeFill,
    undoFill,
    getParticipantName,
    openControl,
  } = useFiringPointAssignmentEditor(assignments, participants, onSave);
  const { relayCount, firingPointCount } = gridState;
  const shortfall = plan.waiting - plan.vacancies;

  return (
    <div className="space-y-4">
      {eventId && competitionTypeId && onAssignmentsApplied && (
        <SquaddingPanel
          eventId={eventId}
          competitionTypeId={competitionTypeId}
          relayCount={relayCount}
          firingPointCount={firingPointCount}
          onApplied={onAssignmentsApplied}
        />
      )}
      <div className="flex items-center justify-between">
        <h4 className="text-[13px] font-semibold text-vscode-text">Firing-point grid</h4>
        {isDirty && (
          <Button size="sm" disabled={isSaving || conflict} onClick={() => void save()}>
            <Save size={13} aria-hidden="true" />
            Save
          </Button>
        )}
      </div>

      {conflict && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-vscode-warning">
          Saved assignments changed. Review the latest grid before editing.
          <Button size="sm" variant="secondary" onClick={reload}>
            Discard edits and load saved grid
          </Button>
        </div>
      )}

      <ConfigBar
        relayCount={relayCount}
        firingPointCount={firingPointCount}
        onRelayCountChange={(count) => edit(resizeGrid(gridState, count, firingPointCount))}
        onFiringPointCountChange={(count) => edit(resizeGrid(gridState, relayCount, count))}
      />

      {supportsLocalAssignment(competitionTypeId) && (
        <section
          aria-label="Local meet"
          className="flex flex-wrap items-center justify-between gap-2 rounded border border-vscode-border bg-vscode-bg p-3"
        >
          <div className="space-y-1 text-xs text-vscode-text-muted">
            <p className="font-medium text-vscode-text">Local meet · Entry order</p>
            <p>Fill vacancies by relay and firing point. Use ISSF computer draw for an official draw.</p>
            <div role="status" className="space-y-1">
              <p>
                {plan.waiting} awaiting placement · {plan.vacancies} vacant
                {plan.excluded > 0 && ` · ${plan.excluded} excluded (DNS/DNF/DSQ/DQB)`}
              </p>
              {plan.assignedNonStarters.length > 0 && (
                <p className="text-vscode-warning">
                  Review existing assignments for non-starters ({plan.assignedNonStarters.join(', ')}).
                </p>
              )}
              {shortfall > 0 && (
                <p className="text-vscode-warning">
                  Short by {shortfall}. Add relays or firing points to place all starters.
                </p>
              )}
              {beforeFill && (
                <p className="text-vscode-text">
                  Preview · {beforeFill.additions} added. Review the grid before saving.
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {beforeFill ? (
              <Button size="sm" variant="secondary" disabled={isSaving || conflict} onClick={undoFill}>
                Undo fill
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                disabled={isSaving || conflict || plan.additions === 0}
                onClick={fill}
              >
                Fill empty points
              </Button>
            )}
            {eventId && (
              <Button size="sm" disabled={isDirty || isSaving || assignments.length === 0} onClick={openControl}>
                Open single-operator control
              </Button>
            )}
          </div>
        </section>
      )}

      <AssignmentGrid
        gridState={gridState}
        beforeFill={beforeFill?.gridState}
        dragOverCell={drag.dragOverCell}
        dragOverValid={drag.dragOverValid}
        getParticipantName={getParticipantName}
        onDragStart={drag.handleDragStart}
        onDragEnd={drag.handleDragEnd}
        onDragOver={drag.handleDragOver}
        onDragEnter={drag.handleDragEnter}
        onDragLeave={drag.handleDragLeave}
        onDrop={drag.handleDrop}
        onCellClick={drag.handleCellClick}
      />

      <ParticipantPool
        participants={participants}
        draggingParticipantId={drag.draggingParticipantId}
        isParticipantAssigned={(id) => plan.assignedIds.has(id)}
        onDragStart={drag.handleDragStart}
        onDragEnd={drag.handleDragEnd}
      />

      {eventId && <StartListPanel eventId={eventId} round={round} sourceDirty={isDirty || isSaving} />}
    </div>
  );
}
