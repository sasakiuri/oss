// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

import { SelectionSchema, SnapshotEntrySchema, type ScreenConfig, type SnapshotEntry } from '../shared/model';

import { AcquiredEntry } from './AcquiredEntry';
import { snapshotKey } from './document';

type EntryMap = Map<string, SnapshotEntry>;
export type InvalidSnapshot = { raw: unknown; key: string | null; error: string };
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
  for (const [index, raw] of snapshots.entries()) {
    const decoded = decode(raw, index);
    if ('failure' in decoded) errors.push(decoded.failure);
    else entries.set(decoded.key, { ...decoded.entry, state: 'saved' });
  }
  return { entries, errors };
}

function revisionConflict(previous: SnapshotEntry | undefined, next: SnapshotEntry): string | null {
  if (!previous) return null;
  if (previous.snapshot.generation !== next.snapshot.generation)
    return 'The selected subject changed generation; select the new subject explicitly';
  if (previous.snapshot.revision > next.snapshot.revision) return 'An older source snapshot was rejected';
  if (previous.snapshot.definition.fingerprint !== next.snapshot.definition.fingerprint)
    return 'The selected subject changed its display definition';
  if (JSON.stringify(previous.snapshot.definition) !== JSON.stringify(next.snapshot.definition))
    return 'The source changed the contents of a pinned definition';
  if (previous.snapshot.revision === next.snapshot.revision) {
    const before = { ...previous.snapshot, capturedAt: 0 };
    const after = { ...next.snapshot, capturedAt: 0 };
    if (JSON.stringify(before) !== JSON.stringify(after))
      return 'Conflicting data was received for the same snapshot revision';
  }
  return null;
}

function markStale(entries: EntryMap, key: string | null, error: string): void {
  if (key === null) return;
  const previous = entries.get(key);
  if (previous) entries.set(key, { ...previous, state: 'stale', error });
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
  const expected = new Set(screens.flatMap((screen) => screen.selections.map(snapshotKey)));
  for (const raw of incoming) {
    const identity = EntryIdentitySchema.safeParse(raw);
    if (identity.success && !expected.has(snapshotKey(identity.data.snapshot)))
      throw new Error('The frame contains an unselected subject');
  }
  const next = new Map(current);
  const errors: InvalidSnapshot[] = [];
  for (const [index, raw] of incoming.entries()) {
    const decoded = decode(raw, index);
    if ('failure' in decoded) {
      const { failure } = decoded;
      errors.push(failure);
      continue;
    }
    // A replacement controller can have an older cache for just one source.
    const { key, entry } = decoded;
    const conflict = revisionConflict(next.get(key), entry);
    if (conflict) markStale(next, key, conflict);
    else next.set(key, { ...entry, receivedAt });
  }

  // Keep the latest valid revision, but a second entry in this frame cannot clear its subject's error.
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
