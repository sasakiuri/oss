import { useState, useCallback } from 'react';

type Grid = (string | null)[][];

export interface GridCell {
  relayIdx: number;
  fpIdx: number;
}

function gridAfterDrop(
  grid: Grid,
  participantId: string,
  relayIdx: number,
  fpIdx: number,
  source: GridCell | null,
): Grid | null {
  const targetRelay = grid[relayIdx];
  if (!targetRelay || fpIdx < 0 || fpIdx >= targetRelay.length) return null;
  if (source && grid[source.relayIdx]?.[source.fpIdx] !== participantId) return null;
  if (source?.relayIdx === relayIdx && source.fpIdx === fpIdx) return grid;

  const nextGrid = grid.map((relay) => [...relay]);
  const nextTargetRelay = nextGrid[relayIdx]!;
  const targetParticipantId = nextTargetRelay[fpIdx] ?? null;
  nextTargetRelay[fpIdx] = participantId;

  if (source) {
    nextGrid[source.relayIdx]![source.fpIdx] = targetParticipantId;
  }

  const participantCounts = new Map<string, number>();
  for (const relay of nextGrid) {
    for (const assignedParticipantId of relay) {
      if (!assignedParticipantId) continue;
      participantCounts.set(assignedParticipantId, (participantCounts.get(assignedParticipantId) ?? 0) + 1);
    }
  }

  if ((participantCounts.get(participantId) ?? 0) > 1) return null;
  if (targetParticipantId && (participantCounts.get(targetParticipantId) ?? 0) > 1) return null;
  return nextGrid;
}

export function isParticipantDropValid(...args: Parameters<typeof gridAfterDrop>): boolean {
  return gridAfterDrop(...args) !== null;
}

interface UseGridDragDropProps {
  grid: Grid;
  onEdit: (grid: Grid) => void;
}

export function useGridDragDrop({ grid, onEdit }: UseGridDragDropProps) {
  const [dragOverCell, setDragOverCell] = useState<GridCell | null>(null);
  const [dragOverValid, setDragOverValid] = useState(false);
  const [draggingParticipantId, setDraggingParticipantId] = useState<string | null>(null);
  const [dragSource, setDragSource] = useState<GridCell | null>(null);

  const handleDragStart = useCallback((e: React.DragEvent, participantId: string, source?: GridCell) => {
    e.dataTransfer.setData('text/plain', participantId);
    e.dataTransfer.effectAllowed = 'move';
    setDraggingParticipantId(participantId);
    setDragSource(source ?? null);
  }, []);

  const handleDragEnd = useCallback(() => {
    setDraggingParticipantId(null);
    setDragSource(null);
    setDragOverCell(null);
    setDragOverValid(false);
  }, []);

  const isDropValid = useCallback(
    (relayIdx: number, fpIdx: number): boolean => {
      const participantId = draggingParticipantId;
      if (!participantId) return false;
      return isParticipantDropValid(grid, participantId, relayIdx, fpIdx, dragSource);
    },
    [draggingParticipantId, dragSource, grid],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent, relayIdx: number, fpIdx: number) => {
      if (!draggingParticipantId) return;

      const valid = isDropValid(relayIdx, fpIdx);
      if (valid) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      }
      setDragOverCell({ relayIdx, fpIdx });
      setDragOverValid(valid);
    },
    [draggingParticipantId, isDropValid],
  );

  const handleDragEnter = useCallback(
    (e: React.DragEvent, relayIdx: number, fpIdx: number) => {
      e.preventDefault();
      if (!draggingParticipantId) return;

      const valid = isDropValid(relayIdx, fpIdx);
      setDragOverCell({ relayIdx, fpIdx });
      setDragOverValid(valid);
    },
    [draggingParticipantId, isDropValid],
  );

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    const relatedTarget = e.relatedTarget as HTMLElement | null;
    if (!relatedTarget || !e.currentTarget.contains(relatedTarget)) {
      setDragOverCell(null);
      setDragOverValid(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent, relayIdx: number, fpIdx: number) => {
      e.preventDefault();
      if (!draggingParticipantId || e.dataTransfer.getData('text/plain') !== draggingParticipantId) return;
      const next = gridAfterDrop(grid, draggingParticipantId, relayIdx, fpIdx, dragSource);
      if (next && next !== grid) onEdit(next);
      handleDragEnd();
    },
    [dragSource, draggingParticipantId, grid, handleDragEnd, onEdit],
  );

  const handleCellClick = useCallback(
    (relayIdx: number, fpIdx: number) => {
      const relay = grid[relayIdx];
      if (!relay?.[fpIdx]) return;
      const next = [...grid];
      next[relayIdx] = [...relay];
      next[relayIdx]![fpIdx] = null;
      onEdit(next);
    },
    [grid, onEdit],
  );

  return {
    dragOverCell,
    dragOverValid,
    draggingParticipantId,
    handleDragStart,
    handleDragEnd,
    handleDragOver,
    handleDragEnter,
    handleDragLeave,
    handleDrop,
    handleCellClick,
  };
}
