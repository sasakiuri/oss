// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useState } from 'react';

import { useEditorSaveState } from '@/renderer/presentation/hooks/useEditorSaveState';
import { useGridDragDrop } from '@/renderer/presentation/hooks/useGridDragDrop';
import { useCompetitionControlStore } from '@/renderer/presentation/stores/domain/competitionControl.store';
import { useNavigationStore } from '@/renderer/presentation/stores/ui/navigation.store';
import type { ParticipantDto } from '@/shared/ipc/contracts';
import {
  gridAssignments,
  gridFromAssignments,
  planLocalFill,
  sameAssignments,
  type AssignmentRow,
  type GridState,
} from './assignmentGrid';

interface Draft {
  base: readonly AssignmentRow[];
  gridState: GridState;
  beforeFill: { gridState: GridState; isDirty: boolean; additions: number } | null;
}

function savedGrid(base: readonly AssignmentRow[]): Draft {
  return { base, gridState: gridFromAssignments(base), beforeFill: null };
}

/** All changes stay in the editor until Save. A later manual edit supersedes an undoable fill. */
export function useFiringPointAssignmentEditor(
  assignments: readonly AssignmentRow[],
  participants: readonly ParticipantDto[],
  onSave: (rows: AssignmentRow[]) => Promise<boolean>,
) {
  const [draft, setDraft] = useState(() => savedGrid(assignments));
  const { isDirty, isSaving, markDirty, discard, refresh, save: submit } = useEditorSaveState();
  const { gridState, beforeFill } = draft;
  const plan = useMemo(() => planLocalFill(gridState, participants), [gridState, participants]);

  // A delayed load or an approved draw must not be overwritten by an older local draft.
  useEffect(() => {
    refresh(() => setDraft(savedGrid(assignments)));
  }, [assignments, refresh]);
  const conflict = isDirty && !isSaving && !sameAssignments(draft.base, assignments);

  function edit(next: GridState, additions?: number) {
    setDraft({
      base: isDirty ? draft.base : assignments,
      gridState: next,
      beforeFill: additions ? { gridState, isDirty, additions } : null,
    });
    markDirty();
  }

  const drag = useGridDragDrop({ grid: gridState.grid, onEdit: (grid) => edit({ ...gridState, grid }) });

  function undoFill() {
    if (!beforeFill || isSaving || conflict) return;
    setDraft({ base: draft.base, gridState: beforeFill.gridState, beforeFill: null });
    if (!beforeFill.isDirty) discard();
  }

  function reload() {
    setDraft(savedGrid(assignments));
    discard();
  }

  async function save() {
    if (!isDirty || conflict || isSaving) return;
    const rows = gridAssignments(gridState);
    await submit(
      () => onSave(rows),
      // Keep any newer manual edits made while saving, and compare them with the newly saved rows.
      () => setDraft((current) => ({ ...current, base: rows, beforeFill: null })),
    );
  }

  function openControl() {
    if (isDirty || isSaving || !assignments.length) return;
    useCompetitionControlStore.getState().setSingleOperator(true);
    useNavigationStore.getState().setActiveScreen('control');
  }

  return {
    openControl,
    gridState,
    drag,
    plan,
    isDirty,
    isSaving,
    conflict,
    reload,
    edit,
    save,
    beforeFill,
    fill: () => {
      if (!isSaving && !conflict && plan.additions > 0) edit(plan.preview, plan.additions);
    },
    undoFill,
    getParticipantName: (id: string) => plan.entries.get(id)?.playerName ?? '?',
  };
}
