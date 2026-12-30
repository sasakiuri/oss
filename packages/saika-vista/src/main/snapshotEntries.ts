// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from '@sasakiuri/saika-protocol/v3/json';
import { z } from 'zod';

import {
  sameSubject,
  SelectionSchema,
  SnapshotEntrySchema,
  type ScreenConfig,
  type SnapshotEntry,
  type SubjectRef,
} from '../shared/model';

import { AcquiredEntry } from './AcquiredEntry';
import { snapshotKey } from './document';
import { subjectsBySource } from './selectionPolicy';

type EntryMap = Map<string, SnapshotEntry>;
export type InvalidSnapshot =
  { raw: unknown; key: string | null; error: string } | { conflicts: unknown[]; key: string; error: string };
export type StagedEntries = { entries: EntryMap; errors: InvalidSnapshot[] };
type DecodedEntry = { key: string; entry: SnapshotEntry } | { failure: InvalidSnapshot };

const EntryIdentitySchema = z.object({ snapshot: SelectionSchema.pick({ sourceId: true, subjectId: true }) });

function decode(raw: unknown, index: number): DecodedEntry {
  const parsed = SnapshotEntrySchema.safeParse(raw);
  if (parsed.success) return { key: snapshotKey(parsed.data.snapshot), entry: parsed.data };
  const identity = EntryIdentitySchema.safeParse(raw);
  const subject = identity.success ? identity.data.snapshot : null;
  const label = subject ? `${subject.sourceId} / ${subject.subjectId}` : `entry ${index + 1} (identity unavailable)`;
  const issue = parsed.error.issues[0];
  return {
    failure: {
      raw,
      key: subject ? snapshotKey(subject) : null,
      error: `Snapshot ${label} is invalid: ${issue?.path.join('.') || 'entry'}: ${issue?.message || 'Validation failed'}`,
    },
  };
}

// A stored entry is never live on restart. Keep damaged originals for the next save.
export function restoreSnapshots(snapshots: readonly unknown[]): StagedEntries {
  const entries: EntryMap = new Map();
  const errors: InvalidSnapshot[] = [];
  const groups = new Map<string, { raw: unknown; entry: SnapshotEntry }[]>();
  for (const [index, raw] of snapshots.entries()) {
    const decoded = decode(raw, index);
    if ('failure' in decoded) {
      errors.push(decoded.failure);
      continue;
    }
    const group = groups.get(decoded.key) ?? [];
    group.push({ raw, entry: decoded.entry });
    groups.set(decoded.key, group);
  }
  for (const [key, group] of groups) {
    // File order carries no revision information. Compare every copy with the
    // newest one so older data cannot roll back a correction or mask a conflict.
    const { entry: latest } = group.reduce((best, candidate) => {
      const a = best.entry.snapshot;
      const b = candidate.entry.snapshot;
      return b.revision > a.revision || (b.revision === a.revision && b.capturedAt > a.capturedAt) ? candidate : best;
    });
    if (group.some(({ entry }) => entry !== latest && revisionConflict(entry, latest))) {
      const { sourceId, subjectId } = latest.snapshot;
      errors.push({
        key,
        conflicts: group.map(({ raw }) => raw),
        error: `Conflicting saved snapshots for ${sourceId} / ${subjectId}`,
      });
      continue;
    }
    entries.set(key, { ...latest, state: 'saved' });
  }
  return { entries, errors };
}

/** Snapshot schemas ensure plain JSON with finite numbers. Compare in serialization order
 * without allocating two strings for the full shot history on every heartbeat. */
function sameValue(left: JsonValue, right: JsonValue): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) if (!sameValue(left[i]!, right[i]!)) return false;
    return true;
  }
  if (Array.isArray(right)) return false;
  // Walk the right-hand keys in order without allocating another array for every shot.
  const keys = Object.keys(left);
  let index = 0;
  for (const key in right) {
    if (!Object.hasOwn(right, key)) continue;
    if (key !== keys[index]) return false;
    const a = left[key]!;
    const b = right[key]!;
    if (a !== b && !sameValue(a, b)) return false;
    index++;
  }
  return index === keys.length;
}

const OLDER_REVISION = 'An older source snapshot was rejected';

function revisionConflict(previous: SnapshotEntry | undefined, next: SnapshotEntry): string | null {
  if (!previous) return null;
  if (previous.snapshot.generation !== next.snapshot.generation)
    return 'The selected subject changed generation; select the new subject explicitly';
  if (previous.snapshot.revision > next.snapshot.revision) return OLDER_REVISION;
  if (previous.snapshot.definition.fingerprint !== next.snapshot.definition.fingerprint)
    return 'The selected subject changed its display definition';
  const sameRevision = previous.snapshot.revision === next.snapshot.revision;
  if (sameRevision) {
    const before = { ...previous.snapshot, capturedAt: 0 };
    const after = { ...next.snapshot, capturedAt: 0 };
    if (sameValue(before, after)) return null;
  }
  if (!sameValue(previous.snapshot.definition, next.snapshot.definition))
    return 'The source changed the contents of a pinned definition';
  return sameRevision ? 'Conflicting data was received for the same snapshot revision' : null;
}

function markStale(entries: EntryMap, key: string | null, error: string): void {
  if (key === null) return;
  const previous = entries.get(key);
  if (previous) entries.set(key, { ...previous, state: 'stale', error });
}

function frameSelection(screens: readonly ScreenConfig[], count: number): (subject: SubjectRef) => boolean {
  // One or two direct lookups can stop at the first match. Bound the scans for larger frames.
  if (count <= 2)
    return (subject) =>
      screens.some((screen) => screen.selections.some((selection) => sameSubject(selection, subject)));
  const bySource = subjectsBySource(screens);
  return ({ sourceId, subjectId }) => bySource.get(sourceId)?.has(subjectId) ?? false;
}

/**
 * A frame targets the applied selections as a whole. Reject foreign identities before
 * staging any entries, then isolate a damaged or conflicting subject from its peers.
 */
export function stageFrame(
  current: ReadonlyMap<string, SnapshotEntry>,
  screens: readonly ScreenConfig[],
  incoming: readonly unknown[],
  receivedAt: number,
): StagedEntries {
  if (incoming.length === 0) return { entries: new Map(current), errors: [] };

  const selected = frameSelection(screens, incoming.length);
  for (const raw of incoming) {
    const identity = EntryIdentitySchema.safeParse(raw);
    if (identity.success && !selected(identity.data.snapshot))
      throw new Error('The frame contains an unselected subject');
  }
  const next = new Map(current);
  const errors: InvalidSnapshot[] = [];
  const conflicts = new Map<string, string>();
  for (const [index, raw] of incoming.entries()) {
    const decoded = decode(raw, index);
    if ('failure' in decoded) {
      const { failure } = decoded;
      errors.push(failure);
      continue;
    }
    // A replacement controller can have an older cache for just one source.
    const { key, entry } = decoded;
    const previous = next.get(key);
    const conflict = revisionConflict(previous, entry);
    if (conflict) {
      conflicts.set(key, conflict);
      continue;
    }
    // A newer revision may replace a cached entry. If it replaces a copy from this
    // frame, the sender mixed revisions even when the older one arrived first.
    if (previous && previous.snapshot.revision < entry.snapshot.revision && previous !== current.get(key)) {
      conflicts.set(key, conflicts.get(key) ?? OLDER_REVISION);
    }
    next.set(key, { ...entry, receivedAt });
  }

  // Keep the latest valid revision, but a second entry in this frame cannot clear its subject's error.
  for (const [key, error] of conflicts) markStale(next, key, error);
  for (const { key, error } of errors) markStale(next, key, error);
  return { entries: next, errors };
}

type SourceOutcome = { accepted: true; key: string; changed: boolean } | { accepted: false; error: Error };

/**
 * Direct arrivals are acknowledged individually. Update the batch copy even for a
 * heartbeat so the next arrival sees it, but only persist revision or state changes.
 */
export function stageSourceEntry(entries: EntryMap, raw: unknown, index: number): SourceOutcome {
  // Direct callers, saved values and remote frames must still pass the full entry schema.
  const decoded =
    raw instanceof AcquiredEntry ? { key: snapshotKey(raw.snapshot), entry: { ...raw } } : decode(raw, index);
  if ('failure' in decoded) return { accepted: false, error: new Error(decoded.failure.error) };
  const { key, entry } = decoded;
  const previous = entries.get(key);
  const conflict = revisionConflict(previous, entry);
  if (conflict) return { accepted: false, error: new Error(conflict) };
  const changed = !previous || previous.snapshot.revision !== entry.snapshot.revision || previous.state !== entry.state;
  entries.set(key, entry);
  return { accepted: true, key, changed };
}
