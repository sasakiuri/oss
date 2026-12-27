// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';

import type { VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';

export interface LaneVistaArchive {
  competitionId: string;
  incarnation: number;
  sessionIds: string[];
  snapshot: VistaSnapshot;
}

export function nextVistaRun({
  id,
  previousArchive,
  shotIds,
  sessionIds,
  epochPrefix,
  fingerprint,
}: {
  id: string;
  previousArchive: LaneVistaArchive | undefined;
  shotIds: ReadonlySet<string>;
  sessionIds: readonly string[];
  epochPrefix: string | null;
  fingerprint: string;
}) {
  const previous = previousArchive?.snapshot;
  const reset =
    (previous?.participants.some((participant) => participant.shots.some((shot) => !shotIds.has(shot.id))) ?? false) ||
    (previousArchive?.sessionIds.some((sessionId) => !sessionIds.includes(sessionId)) ?? false) ||
    (previous !== undefined && epochPrefix !== null && !previous.generation.startsWith(epochPrefix)) ||
    (previous !== undefined && previous.definition.fingerprint !== fingerprint);
  const nextGeneration = () => `${epochPrefix ?? ''}${randomUUID()}`;
  const generation = reset ? nextGeneration() : (previous?.generation ?? nextGeneration());
  const revision = reset ? 0 : (previous?.revision ?? -1) + 1;
  const subjectId = reset ? `run:${generation}` : (previous?.subjectId ?? id);
  const incarnation = (previousArchive?.incarnation ?? 0) + (reset ? 1 : 0);

  return { reset, generation, revision, subjectId, incarnation };
}

// Restored and projected snapshots both pass through VistaSnapshotSchema, which
// fixes the order of every field. Ignore only capture time and revision counters.
const semantic = (value: VistaSnapshot): string =>
  JSON.stringify({
    ...value,
    capturedAt: 0,
    revision: 0,
    clock: value.clock ? { ...value.clock, revision: 0 } : null,
    participants: value.participants.map((participant) => ({
      ...participant,
      clock: participant.clock ? { ...participant.clock, revision: 0 } : null,
    })),
  });

export function changedVistaArchives(
  previousArchive: LaneVistaArchive | undefined,
  current: LaneVistaArchive,
  reset: boolean,
): LaneVistaArchive[] {
  const previous = previousArchive?.snapshot;
  const snapshot = current.snapshot;
  if (previous && semantic(previous) === semantic(snapshot)) return [];
  const archives: LaneVistaArchive[] = [];
  if (reset && previousArchive) {
    // Competitive values remain frozen under the old key. Mark retirement as
    // one newer metadata revision so an already selected screen stops its clock.
    const frozenClock = previous?.clock
      ? { ...previous.clock, revision: previous.clock.revision + 1, state: 'stopped' as const }
      : null;
    archives.push({
      ...previousArchive,
      snapshot: {
        ...previousArchive.snapshot,
        revision: previousArchive.snapshot.revision + 1,
        clock: frozenClock,
        participants: previousArchive.snapshot.participants.map((participant) => ({
          ...participant,
          dataState: 'saved',
          clock: frozenClock,
        })),
      },
    });
  }
  archives.push(current);
  return archives;
}
