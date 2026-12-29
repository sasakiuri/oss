// SPDX-License-Identifier: Apache-2.0
import type { VistaParticipant } from '@sasakiuri/saika-protocol/Vista';

import { findEntry, type ScreenConfig, type Selection, type SnapshotEntry } from '../shared/model';

/** The ID by which a selection follows a participant: its lane, or the athlete across lane changes. */
export function participantKey(follow: Selection['follow'], participant: VistaParticipant): string {
  return follow === 'lane' ? participant.laneId : participant.id;
}

/** Keep receipt order for available choices and saved order for missing reservations. */
export function participantOptions(selection: Selection, participants: readonly VistaParticipant[]) {
  const chosen = new Set(selection.participantIds);
  const available = new Set<string>();
  const options = participants.map((participant) => {
    const id = participantKey(selection.follow, participant);
    available.add(id);
    return { id, participant, checked: chosen.has(id) };
  });
  return { options, unavailable: selection.participantIds.filter((id) => !available.has(id)) };
}

export type DisplaySlot = {
  key: string;
  selection: Selection;
  entry?: SnapshotEntry;
  participant?: VistaParticipant;
  requestedId?: string;
};

interface SelectedSubject {
  selection: Selection;
  entry: SnapshotEntry | undefined;
}

/** Preserve selection order and first-match semantics without scanning every receipt for each source. */
export function selectedSubjects(selections: Selection[], entries: SnapshotEntry[]): SelectedSubject[] {
  if (selections.length <= 1) {
    return selections.map((selection) => ({ selection, entry: findEntry(entries, selection) }));
  }
  // Neither ID is globally unique, and both may contain separators.
  const sources = new Map<string, Map<string, SnapshotEntry>>();
  for (const entry of entries) {
    const { sourceId, subjectId } = entry.snapshot;
    let subjects = sources.get(sourceId);
    if (!subjects) {
      subjects = new Map();
      sources.set(sourceId, subjects);
    }
    if (!subjects.has(subjectId)) subjects.set(subjectId, entry);
  }
  return selections.map((selection) => ({
    selection,
    entry: sources.get(selection.sourceId)?.get(selection.subjectId),
  }));
}

/** Count the editor's positions without materializing target cards. An empty receipt reserves one position. */
export function positionCount(subjects: SelectedSubject[]): number | null {
  let count = 0;
  for (const { selection, entry } of subjects) {
    if (selection.participantIds.length) count += selection.participantIds.length;
    else if (entry) count += Math.max(1, entry.snapshot.participants.length);
    else return null;
  }
  return count;
}

export function selectedSlots(config: ScreenConfig, entries: SnapshotEntry[]): DisplaySlot[] {
  if (config.selections.length === 1) {
    const selection = config.selections[0]!;
    return slotsForSelection(selection, findEntry(entries, selection));
  }
  return selectedSubjects(config.selections, entries).flatMap(({ selection, entry }, index) =>
    slotsForSelection(selection, entry, index),
  );
}

export function slotsForSelection(selection: Selection, entry: SnapshotEntry | undefined, index = 0): DisplaySlot[] {
  const participants = entry?.snapshot.participants ?? [];
  const { follow, participantIds } = selection;
  const slot = (id: string, participant: VistaParticipant | undefined): DisplaySlot => ({
    key: `${index}:${id}`,
    selection,
    entry,
    requestedId: id,
    participant,
  });
  // Both lane and athlete IDs are unique in a validated snapshot.
  if (!participantIds.length) {
    if (!participants.length) return [{ key: `${index}:waiting`, selection, entry }];
    return participants.map((p) => slot(participantKey(follow, p), p));
  }
  if (participantIds.length === 1) {
    const id = participantIds[0]!;
    const participant = participants.find((p) => participantKey(follow, p) === id);
    return [slot(id, participant)];
  }
  const byId = new Map<string, VistaParticipant>();
  for (const p of participants) byId.set(participantKey(follow, p), p);
  return participantIds.map((id) => slot(id, byId.get(id)));
}
