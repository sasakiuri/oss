// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';

import type { VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';

export interface LaneVistaArchive {
  competitionId: string;
  incarnation: number;
  sessionIds: string[];
  snapshot: VistaSnapshot;
}

interface VistaRunInput {
  id: string;
  previousArchive: LaneVistaArchive | undefined;
  shotIds: ReadonlySet<string>;
  sessionIds: readonly string[];
  epochPrefix: string | null;
  fingerprint: string;
}

// An extended or reordered history still belongs to this run. Lost records or a new reset marker do not.
function startsNewRun({ previousArchive, shotIds, sessionIds, epochPrefix, fingerprint }: VistaRunInput): boolean {
  if (!previousArchive) return false;
  const { snapshot } = previousArchive;
  if (snapshot.participants.some(({ shots }) => shots.some(({ id }) => !shotIds.has(id)))) return true;
  const linked = new Set(sessionIds);
  return (
    previousArchive.sessionIds.some((id) => !linked.has(id)) ||
    (epochPrefix !== null && !snapshot.generation.startsWith(epochPrefix)) ||
    snapshot.definition.fingerprint !== fingerprint
  );
}

export function nextVistaRun(input: VistaRunInput) {
  const { id, previousArchive, epochPrefix } = input;
  const previous = previousArchive?.snapshot;
  const reset = startsNewRun(input);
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

/** Missing source data retires a live view once. Each clock retains its own sample and revision. */
export function unconfirmedVistaArchives(archive: LaneVistaArchive | undefined): LaneVistaArchive[] {
  if (!archive) return [];
  const { snapshot } = archive;
  if (
    snapshot.clock?.state !== 'running' &&
    snapshot.participants.every(
      (participant) => participant.dataState === 'saved' && participant.clock?.state !== 'running',
    )
  )
    return [];
  const stopClock = (clock: VistaSnapshot['clock']): VistaSnapshot['clock'] =>
    clock?.state === 'running' ? { ...clock, revision: clock.revision + 1, state: 'stopped' } : clock;
  return [
    {
      ...archive,
      snapshot: {
        ...snapshot,
        revision: snapshot.revision + 1,
        clock: stopClock(snapshot.clock),
        participants: snapshot.participants.map((participant) => ({
          ...participant,
          dataState: 'saved',
          clock: stopClock(participant.clock),
        })),
      },
    },
  ];
}
