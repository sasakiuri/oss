import { useState, useCallback } from 'react';

export interface GridState {
  relayCount: number;
  firingPointCount: number;
  grid: (string | null)[][];
}

export interface GridCell {
  relayIdx: number;
  fpIdx: number;
}

function placeParticipant(
  grid: GridState['grid'],
  participantId: string,
  relayIdx: number,
  fpIdx: number,
  source: GridCell | null,
) {
  const nextGrid = grid.map((relay) => [...relay]);
  const target = nextGrid[relayIdx];
  if (!target) return null;
  const targetParticipantId = target[fpIdx] ?? null;
  target[fpIdx] = participantId;
  if (source) {
    const from = nextGrid[source.relayIdx];
    if (from) from[source.fpIdx] = targetParticipantId;
  }
  return { nextGrid, targetParticipantId };
}

export function isParticipantDropValid(
  grid: GridState['grid'],
  participantId: string,
  relayIdx: number,
  fpIdx: number,
  source: GridCell | null,
): boolean {
  const targetRelay = grid[relayIdx];
  if (!targetRelay || fpIdx < 0 || fpIdx >= targetRelay.length) return false;
  if (source?.relayIdx === relayIdx && source.fpIdx === fpIdx) return true;

  if (source) {
    const from = grid[source.relayIdx];
    if (!from || source.fpIdx < 0 || source.fpIdx >= from.length) return false;
  }
  const { nextGrid, targetParticipantId } = placeParticipant(grid, participantId, relayIdx, fpIdx, source)!;

  const participantCounts = new Map<string, number>();
  for (const relay of nextGrid) {
    for (const assignedParticipantId of relay) {
      if (!assignedParticipantId) continue;
      participantCounts.set(assignedParticipantId, (participantCounts.get(assignedParticipantId) ?? 0) + 1);
    }
  }

  if ((participantCounts.get(participantId) ?? 0) > 1) return false;
  return targetParticipantId === null || (participantCounts.get(targetParticipantId) ?? 0) <= 1;
}

interface UseGridDragDropProps {
  gridState: GridState;
  setGridState: React.Dispatch<React.SetStateAction<GridState>>;
  markDirty: () => void;
}

export function useGridDragDrop({ gridState, setGridState, markDirty }: UseGridDragDropProps) {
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
      return isParticipantDropValid(gridState.grid, participantId, relayIdx, fpIdx, dragSource);
    },
    [draggingParticipantId, dragSource, gridState.grid],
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
      const participantId = e.dataTransfer.getData('text/plain');
      if (!participantId) return;

      if (!isDropValid(relayIdx, fpIdx)) return;

      setGridState((prev) => {
        const placement = placeParticipant(prev.grid, participantId, relayIdx, fpIdx, dragSource);
        return placement ? { ...prev, grid: placement.nextGrid } : prev;
      });
      markDirty();
      setDragOverCell(null);
      setDragOverValid(false);
      setDraggingParticipantId(null);
      setDragSource(null);
    },
    [dragSource, isDropValid, setGridState, markDirty],
  );

  const handleCellClick = useCallback(
    (relayIdx: number, fpIdx: number) => {
      setGridState((prev) => {
        const relay = prev.grid[relayIdx];
        if (!relay || !relay[fpIdx]) return prev;
        const newGrid = prev.grid.map((r) => [...r]);
        const targetRelay = newGrid[relayIdx];
        if (targetRelay) targetRelay[fpIdx] = null;
        return { ...prev, grid: newGrid };
      });
      markDirty();
    },
    [setGridState, markDirty],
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
