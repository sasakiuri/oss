// SPDX-License-Identifier: Apache-2.0
import type { ParticipantDto, SaveFiringPointAssignmentsPayload } from '@/shared/ipc/contracts';
import { isStartingEntryStatus } from '@/shared/ipc/contracts/championship.contract';

export type AssignmentRow = SaveFiringPointAssignmentsPayload['assignments'][number];

export interface GridState {
  relayCount: number;
  firingPointCount: number;
  grid: (string | null)[][];
}

export function gridFromAssignments(rows: readonly AssignmentRow[]): GridState {
  const relayCount = Math.max(1, ...rows.map((row) => row.relayNumber));
  const firingPointCount = Math.max(1, ...rows.map((row) => row.firingPointNumber));
  const grid = Array.from({ length: relayCount }, () => Array<string | null>(firingPointCount).fill(null));
  for (const row of rows) {
    grid[row.relayNumber - 1]![row.firingPointNumber - 1] = row.participantId;
  }
  return { relayCount, firingPointCount, grid };
}

export function resizeGrid(state: GridState, relayCount: number, firingPointCount: number): GridState {
  const grid = Array.from({ length: relayCount }, (_, relay) =>
    Array.from({ length: firingPointCount }, (_, point) => state.grid[relay]?.[point] ?? null),
  );
  return { relayCount, firingPointCount, grid };
}

export function gridAssignments({ grid }: GridState): AssignmentRow[] {
  const rows: AssignmentRow[] = [];
  grid.forEach((relay, relayIndex) => {
    relay.forEach((participantId, pointIndex) => {
      if (participantId !== null) {
        rows.push({ relayNumber: relayIndex + 1, firingPointNumber: pointIndex + 1, participantId });
      }
    });
  });
  return rows;
}

/** Local entry-order placement only. Draw constraints and approvals belong to the separate ISSF workflow. */
export function planLocalFill(state: GridState, participants: readonly ParticipantDto[]) {
  const assignedIds = new Set<string>();
  let vacancies = 0;
  for (const relay of state.grid) {
    for (const id of relay) {
      if (id === null) vacancies++;
      else assignedIds.add(id);
    }
  }

  const entries = new Map(participants.map((participant) => [participant.id, participant]));
  const waiting: ParticipantDto[] = [];
  const assignedNonStarters: string[] = [];
  let excluded = 0;
  for (const participant of entries.values()) {
    if (!isStartingEntryStatus(participant.entryStatus ?? 'COMPETING')) {
      excluded++;
      if (assignedIds.has(participant.id)) assignedNonStarters.push(participant.playerName);
    } else if (!assignedIds.has(participant.id)) {
      waiting.push(participant);
    }
  }
  waiting.sort((a, b) => a.sortOrder - b.sortOrder);
  const additions = Math.min(vacancies, waiting.length);
  let index = 0;
  const grid = state.grid.map((relay) => relay.map((id) => id ?? waiting[index++]?.id ?? null));
  return {
    entries,
    assignedIds,
    assignedNonStarters,
    vacancies,
    waiting: waiting.length,
    excluded,
    additions,
    preview: { ...state, grid },
  };
}

/** Both the store and the grid emit rows in relay/point order. A save can replace their database IDs. */
export function sameAssignments(left: readonly AssignmentRow[], right: readonly AssignmentRow[]): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every((row, index) => {
        const other = right[index]!;
        return (
          row.relayNumber === other.relayNumber &&
          row.firingPointNumber === other.firingPointNumber &&
          row.participantId === other.participantId
        );
      }))
  );
}
