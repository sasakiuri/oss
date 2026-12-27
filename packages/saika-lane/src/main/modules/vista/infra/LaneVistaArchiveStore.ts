// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { replaceFile } from '@sasakiuri/saika-platform/files';
import { VistaSnapshotSchema, type VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';
import { z } from 'zod';

import type { LaneVistaArchive } from '../application/LaneVistaArchive';

// Retain extension fields when retiring a previously saved run.
const archiveSchema = z.looseObject({
  competitionId: z.string().min(1),
  incarnation: z.int().nonnegative(),
  sessionIds: z.array(z.string()),
  snapshot: VistaSnapshotSchema,
});

function fileName(subjectId: string): string {
  return `${Buffer.from(subjectId).toString('hex')}.json`;
}

/** Even a truncated file can protect its original subject. Reject partial hex and invalid UTF-8. */
function subjectFromFile(file: string): string | undefined {
  const subject = Buffer.from(file.slice(0, -'.json'.length), 'hex').toString('utf8');
  return subject && fileName(subject) === file ? subject : undefined;
}

function competitionFrom(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || !('competitionId' in value)) return undefined;
  const id = value.competitionId;
  return typeof id === 'string' && id.length <= 256 ? id : undefined;
}

/** Owns the saved runs and the indexes of snapshots that made it to disk. */
export class LaneVistaArchiveStore {
  private readonly snapshots = new Map<string, VistaSnapshot>();
  private readonly current = new Map<string, LaneVistaArchive>();
  private readonly blockedFiles = new Set<string>();
  private readonly blockedCompetitions = new Set<string>();
  private readonly unavailable = new Map<string, VistaSnapshot | null>();

  constructor(
    private readonly directory: string,
    sourceId: string,
  ) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const restored: Array<{ competitionId: string; subjectId: string }> = [];
    for (const file of readdirSync(directory)) {
      if (!file.endsWith('.json')) continue;
      const archive = this.restore(file, sourceId);
      if (!archive) continue;
      const { competitionId, incarnation, snapshot } = archive;
      this.snapshots.set(snapshot.subjectId, snapshot);
      restored.push({ competitionId, subjectId: snapshot.subjectId });
      if ((this.current.get(competitionId)?.incarnation ?? -1) < incarnation) this.current.set(competitionId, archive);
    }

    // An unreadable run invalidates its siblings regardless of directory enumeration order.
    for (const { competitionId, subjectId } of restored) {
      if (!this.isBlocked(competitionId)) continue;
      this.unavailable.set(subjectId, this.snapshots.get(subjectId)!);
    }
  }

  get hasUnreadableFiles(): boolean {
    return this.blockedFiles.size > 0;
  }

  /** A null entry identifies a file whose name, but not contents, could be recovered. */
  get unavailableSubjects(): ReadonlyMap<string, VistaSnapshot | null> {
    return this.unavailable;
  }

  get bySubject(): ReadonlyMap<string, VistaSnapshot> {
    return this.snapshots;
  }

  get byCompetition(): ReadonlyMap<string, LaneVistaArchive> {
    return this.current;
  }

  isBlocked(competitionId: string): boolean {
    return this.blockedCompetitions.has(competitionId);
  }

  async persist(archive: LaneVistaArchive): Promise<void> {
    const { subjectId } = archive.snapshot;
    const name = fileName(subjectId);
    if (this.blockedFiles.has(name) || this.isBlocked(archive.competitionId))
      throw new Error('The saved Vista archive is protected for recovery');
    // A complete archive and its incarnation marker are one durable replacement.
    await replaceFile(join(this.directory, name), JSON.stringify(archive), { mode: 0o600 });
    this.snapshots.set(subjectId, archive.snapshot);
    this.current.set(archive.competitionId, archive);
  }

  private restore(file: string, sourceId: string): LaneVistaArchive | undefined {
    let saved: unknown;
    try {
      saved = JSON.parse(readFileSync(join(this.directory, file), 'utf8'));
      const archive = archiveSchema.parse(saved);
      if (archive.snapshot.sourceId === sourceId) return archive;
    } catch {
      // Unreadable, invalid and foreign files all stay in place for recovery.
    }

    this.blockedFiles.add(file);
    const competitionId = competitionFrom(saved);
    if (competitionId) this.blockedCompetitions.add(competitionId);
    const subjectId = subjectFromFile(file);
    if (subjectId) {
      this.blockedCompetitions.add(subjectId);
      this.unavailable.set(subjectId, null);
    }
    return undefined;
  }
}
