// SPDX-License-Identifier: Apache-2.0
import type { EventResultLink } from '@/main/modules/results';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';

import type { DirectorVistaResultProjection, VistaOperations } from './VistaSourceModel';

type BoardRow = ResultBoardSnapshotDto['results'][number];

interface PublishedRow {
  readonly row: BoardRow;
  projection?: DirectorVistaResultProjection;
}

/** The last checkpoint for a Lane supersedes earlier decisions even while its command is pending. */
export function indexLatestDecisions(
  decisions: VistaOperations['decisions'],
): ReadonlyMap<string, VistaOperations['decisions'][number]> {
  const latest = new Map<string, VistaOperations['decisions'][number]>();
  for (const decision of decisions) latest.set(decision.selectedLaneId, decision);
  return latest;
}

/** Preserve Array.find's first match when a saved ID appears more than once. */
export function indexFirstById<T>(items: readonly T[], identify: (item: T) => string): ReadonlyMap<string, T> {
  const index = new Map<string, T>();
  for (const item of items) {
    const id = identify(item);
    if (!index.has(id)) index.set(id, item);
  }
  return index;
}

/** Match the same official row for published scores and declared Final placings. */
export function indexPublishedRows(
  board: ResultBoardSnapshotDto,
  links: readonly EventResultLink[],
  projections: readonly DirectorVistaResultProjection[] = [],
): ReadonlyMap<string, Readonly<PublishedRow> | undefined> {
  const rows = indexFirstById(board.results, (row) => row.resultId);

  const participants = new Map<string, PublishedRow | undefined>();
  for (const { participantId, id } of links) {
    // A participant's first link takes precedence even if the board does not contain its result.
    if (participants.has(participantId)) continue;
    const row = rows.get(id);
    participants.set(participantId, row && { row });
  }
  for (const projection of projections) {
    const match = participants.get(projection.participantId);
    if (match && match.row.resultId === projection.resultId) match.projection ??= projection;
  }
  return participants;
}
